/**
 * POST /api/heming —— AI 合盘分析（流式）
 *
 * 请求：{ chartA: ZiweiChart, chartB: ZiweiChart, question?: string }
 * 响应：SSE，逐段 `data: {"delta":{"text":"..."}}`，结尾 `data: [DONE]`
 */
import type { ZiweiChart } from '@/lib/ziwei/types';
import type { ChatMessage } from '@/lib/ai/llm';
import { resolveProvider, streamChat, sseResponse } from '@/lib/ai/llm';
import { chartBrief } from '@/lib/ziwei/chart-brief';
import {
  HEMING_METHODOLOGY,
  HEMING_SCORE_CRITERIA,
  SIHUA_IN_FUQI_GU,
  STAR_IN_FUQI_GU,
  MARRIAGE_STARS_BRIEF,
} from '@/lib/ziwei/heming-knowledge';
import { BRANCHES } from '@/lib/ziwei/constants';
import { rateLimitOrResponse, parseBody } from '@/lib/server/guard';
import { gate } from '@/lib/server/quota-guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const isChart = (c: unknown): c is ZiweiChart =>
  !!c && typeof c === 'object' && Array.isArray((c as ZiweiChart).palaces) &&
  (c as ZiweiChart).palaces.length === 12;

/** 取某宫的主星名，用于给模型标注夫妻宫/福德宫主角 */
function majorStars(chart: ZiweiChart, palaceName: string): string {
  const p = chart.palaces.find((x) => x.name.includes(palaceName));
  if (!p) return '（无此宫）';
  const majors = p.stars.filter((s) => s.type === 'major');
  const list = (majors.length ? majors : p.stars).map((s) => s.name + (s.siHua ? `化${s.siHua}` : ''));
  return `${BRANCHES[p.branch]}宫 ${list.join('、') || '空宫'}`;
}

function knowledgeFor(chart: ZiweiChart): string {
  const fuqi = chart.palaces.find((p) => p.name.includes('夫妻'));
  const majors = fuqi?.stars.filter((s) => s.type === 'major').map((s) => s.name) ?? [];
  const notes = majors
    .map((n) => {
      const k = STAR_IN_FUQI_GU[n];
      return k ? `- ${n}在夫妻宫：${k.summary}；吉象：${k.good}；凶象：${k.bad}` : null;
    })
    .filter(Boolean);
  return notes.length ? notes.join('\n') : '- （夫妻宫无主星，按借对宫论）';
}

export async function POST(req: Request) {
  // 每日配额（会员 30 / 免费 2）+ 每分钟限流（会员 20 / 免费 5）
  const g = await gate('heming');
  if (g.blocked) return g.blocked;
  const blocked = await rateLimitOrResponse(req, `heming:${g.uid || 'anon'}`, g.member ? 20 : 5);
  if (blocked) return blocked;

  const parsed = await parseBody<{ chartA?: unknown; chartB?: unknown; question?: unknown }>(req, 512_000);
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: parsed.status });
  const body = parsed.body;

  const { chartA, chartB } = body;
  if (!isChart(chartA) || !isChart(chartB)) {
    return Response.json({ error: '缺少有效的双方命盘数据' }, { status: 400 });
  }

  const cfg = resolveProvider();
  if (!cfg) {
    return Response.json(
      { error: '服务端未配置模型 API Key，请在 .env.local 填写 DEEPSEEK_API_KEY 后重启服务' },
      { status: 500 },
    );
  }

  const question =
    typeof body.question === 'string' && body.question.trim()
      ? body.question.trim().slice(0, 500)
      : '请对这两张命盘做一次完整的合盘分析。';

  const scoreLines = Object.entries(HEMING_SCORE_CRITERIA)
    .map(([k, v]) => `- ${k}：${v}`)
    .join('\n');
  const sihuaLines = Object.entries(SIHUA_IN_FUQI_GU).map(([k, v]) => `- ${k}：${v}`).join('\n');
  const marriageStars = Object.entries(MARRIAGE_STARS_BRIEF).map(([k, v]) => `- ${k}：${v}`).join('\n');

  const systemContent = `你是一位精通紫微斗数的命理师，专长合盘（婚姻匹配）分析，体系遵循倪海厦《天纪》。

${HEMING_METHODOLOGY}

## 夫妻宫四化断语
${sihuaLines}

## 婚姻相关杂曜
${marriageStars}

## 合盘评级标准（必须给出星级结论）
${scoreLines}

## 作答要求
1. 只依据给出的两张命盘推断，不得虚构星曜、宫位、四化。
2. 必须同时分析双方「命宫 + 夫妻宫 + 福德宫」，这是倪师体系的核心双宫联参。
3. 输出结构：① 双方性格匹配度 ② 夫妻宫互看（是否天作之合）③ 福德宫看长久 ④ 潜在冲突与化解 ⑤ 综合星级（五星制）与建议。
4. 口语化、结论先行，每条判断后面注明盘面依据。600–900 字。
5. 不作绝对化的凶断，涉及分离风险时用「需注意」表述并给经营建议。

【甲方命盘】
${chartBrief(chartA)}
甲方的夫妻宫：${majorStars(chartA, '夫妻')}
甲方的福德宫：${majorStars(chartA, '福德')}
【甲方夫妻宫主星断语】
${knowledgeFor(chartA)}

【乙方命盘】
${chartBrief(chartB)}
乙方的夫妻宫：${majorStars(chartB, '夫妻')}
乙方的福德宫：${majorStars(chartB, '福德')}
【乙方夫妻宫主星断语】
${knowledgeFor(chartB)}`;

  const messages: ChatMessage[] = [
    { role: 'system', content: systemContent },
    { role: 'user', content: question },
  ];
  await g.record(true);

  return sseResponse(
    streamChat(cfg, messages, { temperature: 0.7, maxTokens: 2600, signal: req.signal }),
    { signal: req.signal },
  );
}
