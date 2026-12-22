/**
 * POST /api/interpret —— AI 命理对话（流式）
 *
 * 请求：{ chart: ZiweiChart, messages: { role, content }[] }
 * 响应：SSE，逐段 `data: {"delta":{"text":"..."}}`，结尾 `data: [DONE]`
 *
 * 模型通过 .env.local 配置（AI_PROVIDER / DEEPSEEK_API_KEY 等）。
 */
import type { ZiweiChart } from '@/lib/ziwei/types';
import type { ChatMessage } from '@/lib/ai/llm';
import { resolveProvider, streamChat, sseResponse } from '@/lib/ai/llm';
import { chartBrief } from '@/lib/ziwei/chart-brief';
import { rateLimitOrResponse, parseBody } from '@/lib/server/guard';
import { gate } from '@/lib/server/quota-guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const SYSTEM_PROMPT = `你是一位精通紫微斗数的命理师，体系严格遵循倪海厦《天纪》紫微斗数讲义，兼参《紫微斗数全书》《骨髓赋》等古籍。

作答要求：
1. 只依据下方给出的命盘数据推断，不得虚构盘上没有的星曜、宫位或四化。
2. 先说结论，再说盘面依据（哪一宫、哪颗星、什么亮度、什么四化、会照何星）。
3. 涉及吉凶时给出条件与程度，不要绝对化；涉及健康只作提醒，不作医疗诊断。
4. 语言平实、口语化，像面对面解盘，避免堆砌术语，术语出现时顺带一句解释。
5. 结构清晰：用短段落或小标题，不要长篇大论。回答一般 300–600 字，用户要求详细时可展开。
6. 命理属传统术数，仅供参悟与参考，不作人生重大决定的唯一依据（必要时点到为止，不必每次重复免责声明）。`;

function sanitizeMessages(raw: unknown): ChatMessage[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((m): m is { role: string; content: string } =>
      !!m && typeof m === 'object' && typeof (m as { content?: unknown }).content === 'string')
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .slice(-12)
    .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content.slice(0, 4000) }));
}

export async function POST(req: Request) {
  // 每日配额（会员 60 / 免费 5）+ 每分钟限流（会员 30 / 免费 8）
  const g = await gate('interpret');
  if (g.blocked) return g.blocked;
  const blocked = await rateLimitOrResponse(req, `interpret:${g.uid || 'anon'}`, g.member ? 30 : 8);
  if (blocked) return blocked;

  const parsed = await parseBody<{ chart?: ZiweiChart; messages?: unknown }>(req, 256_000);
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: parsed.status });
  const body = parsed.body;

  const chart = body.chart;
  if (!chart || !Array.isArray(chart.palaces) || chart.palaces.length !== 12) {
    return Response.json({ error: '缺少有效的命盘数据' }, { status: 400 });
  }

  const messages = sanitizeMessages(body.messages);
  if (!messages.length) {
    return Response.json({ error: '缺少提问内容' }, { status: 400 });
  }

  const cfg = resolveProvider();
  if (!cfg) {
    return Response.json(
      { error: '服务端未配置模型 API Key，请在 .env.local 填写 DEEPSEEK_API_KEY 后重启服务' },
      { status: 500 },
    );
  }

  let patterns = '';
  try {
    const { detectPatterns } = await import('@/lib/ziwei/patterns');
    const found = detectPatterns(chart).slice(0, 8);
    if (found.length) {
      patterns = '\n【格局识别】\n' + found.map((p) => `- ${p.name}（${p.level}）`).join('\n');
    }
  } catch {
    // 格局识别失败不影响解读
  }

  const systemContent =
    `${SYSTEM_PROMPT}\n\n【命盘数据】\n${chartBrief(chart)}${patterns}\n\n` +
    '以上命盘数据由排盘引擎生成，是你解盘的唯一依据。';

  const apiMessages: ChatMessage[] = [{ role: 'system', content: systemContent }, ...messages];
  await g.record(true);

  return sseResponse(
    streamChat(cfg, apiMessages, { temperature: 0.75, maxTokens: 2400, signal: req.signal }),
    { signal: req.signal },
  );
}
