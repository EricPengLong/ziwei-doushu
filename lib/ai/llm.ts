/**
 * lib/ai/llm —— OpenAI 兼容协议的流式调用封装
 *
 * 通过环境变量选择服务商（见 .env.example）：
 *   AI_PROVIDER=deepseek   → DEEPSEEK_API_KEY / DEEPSEEK_BASE_URL / DEEPSEEK_MODEL
 *   AI_PROVIDER=mimo       → MIMO_API_KEY / MIMO_BASE_URL / MIMO_MODEL
 *
 * 只依赖全局 fetch，无第三方 SDK。仅在服务端使用。
 */

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ProviderConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  provider: string;
}

/** 从环境变量读取服务商配置；未配置时返回 null。 */
export function resolveProvider(): ProviderConfig | null {
  const provider = (process.env.AI_PROVIDER || 'deepseek').toLowerCase();

  const pick = (prefix: string, defaults: { baseUrl: string; model: string }) => {
    const apiKey = process.env[`${prefix}_API_KEY`];
    if (!apiKey) return null;
    return {
      apiKey,
      baseUrl: (process.env[`${prefix}_BASE_URL`] || defaults.baseUrl).replace(/\/+$/, ''),
      model: process.env[`${prefix}_MODEL`] || defaults.model,
      provider: prefix.toLowerCase(),
    };
  };

  if (provider === 'mimo') {
    return pick('MIMO', { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' });
  }
  return pick('DEEPSEEK', { baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat' });
}

/**
 * 流式对话：逐段 yield 文本增量（不含空增量）。
 * 非 2xx 时抛出带服务端错误信息的异常。
 */
/** 单次上游请求硬超时：上游挂起时不能无限占着连接与模型额度 */
const UPSTREAM_TIMEOUT_MS = 60_000;

export async function* streamChat(
  cfg: ProviderConfig,
  messages: ChatMessage[],
  opts: { temperature?: number; maxTokens?: number; signal?: AbortSignal } = {},
): AsyncGenerator<string> {
  const timeout = AbortSignal.timeout(UPSTREAM_TIMEOUT_MS);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey}`,
    },
    body: JSON.stringify({
      model: cfg.model,
      messages,
      stream: true,
      temperature: opts.temperature ?? 0.7,
      max_tokens: opts.maxTokens ?? 2000,
    }),
    signal,
  });

  if (!res.ok || !res.body) {
    // 上游响应体常含内部错误细节 / 请求上下文，绝不回显到浏览器 SSE 流里
    try { await res.body?.cancel(); } catch { /* ignore */ }
    throw new Error(`上游模型返回 ${res.status}，请稍后重试`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        const json = JSON.parse(payload);
        const delta: string = json.choices?.[0]?.delta?.content ?? '';
        if (delta) yield delta;
      } catch {
        // 半截 JSON（跨 chunk 边界）或心跳行，跳过
      }
    }
  }
}

/**
 * 把 ASCII SSE 数据包装成前端期望的协议：data: {"delta":{"text":...}} … data: [DONE]
 * 带输出字节 / 总时长 / 客户端断开三重终止条件，避免上游挂起或异常长输出
 * 无限占住连接并持续消耗模型额度。
 */
export function sseResponse(
  gen: AsyncGenerator<string>,
  opts: { signal?: AbortSignal; maxBytes?: number; maxMs?: number } = {},
): Response {
  const encoder = new TextEncoder();
  const maxBytes = opts.maxBytes ?? 256_000;
  const maxMs = opts.maxMs ?? 90_000;
  const started = Date.now();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let bytes = 0;
      let closed = false;
      const push = (text: string) => {
        if (closed) return;
        const chunk = encoder.encode(text);
        bytes += chunk.byteLength;
        try { controller.enqueue(chunk); } catch { closed = true; }
      };
      const send = (obj: unknown) => push(`data: ${JSON.stringify(obj)}\n\n`);
      const onAbort = () => { closed = true; };
      opts.signal?.addEventListener('abort', onAbort, { once: true });
      try {
        for await (const delta of gen) {
          if (closed || opts.signal?.aborted) break;
          if (bytes > maxBytes || Date.now() - started > maxMs) {
            send({ delta: { text: '\n\n[解读中断] 生成超出安全上限，已自动停止' } });
            break;
          }
          send({ delta: { text: delta } });
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message.slice(0, 120) : '生成失败';
        send({ delta: { text: `\n\n[解读中断] ${reason}` } });
      } finally {
        opts.signal?.removeEventListener('abort', onAbort);
        push('data: [DONE]\n\n');
        if (!closed) { try { controller.close(); } catch { /* 客户端已断开 */ } }
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
