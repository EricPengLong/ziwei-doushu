/**
 * POST /api/fortune —— 指定年份的流年运势简报（流式）
 *
 * 请求：{ chart: ZiweiChart, year: number, focus?: 'all'|'career'|'love'|'wealth'|'health' }
 * 响应：SSE，逐段 data: {"delta":{"text":"..."}}，结尾 data: [DONE]
 *
 * 流年盘面由本地排盘引擎的工具函数推算，模型只负责 interpret，不虚构星曜。
 */
import type { ZiweiChart } from '@/lib/ziwei/types';
import type { ChatMessage } from '@/lib/ai/llm';
import { resolveProvider, streamChat, sseResponse } from '@/lib/ai/llm';
import { chartBrief } from '@/lib/ziwei/chart-brief';
import { getLiuNianSiHua, getYearBranchIndex, getYearStemIndex } from '@/lib/ziwei/sihua';
import { BRANCHES, STEMS } from '@/lib/ziwei/constants';
import { rateLimitOrResponse, parseBody } from '@/lib/server/guard';
import { gate } from '@/lib/server/quota-guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const FOCUS_LABEL: Record<string, string> = {
  all: '综合运势', career: '事业功名', love: '感情人际', wealth: '财运', health: '健康与状态',
};

const SYSTEM_PROMPT = `你是一位精通紫微斗数的命理师，体系遵循倪海厦《天纪》紫微斗数讲义。现在要为命主解读某一年的流年运势。

【方法论】
1. 流年以该年地支所落的本命宫为「流年命宫」，同时看对宫与三合方，构成三方四正。
2. 该年天干四化要叠到本命盘上：化禄看机遇与资源，化权看掌控与压力，化科看贵人声誉，化忌看阻滞与需留意处；四化星落在哪一宫，就影响哪一类事务。
3. 大限定十年格局，流年只是这一年在这格局里的起落，不可脱离大限单独下结论。
4. 只依据给出的盘面数据推断，不得虚构星曜、宫位或四化。

【作答要求】
1. 结论先行、口语化，每条判断后注明盘面依据（哪宫、哪星、什么四化）。
2. 输出结构：① 这一年的一句话主题 ② 事业与财运 ③ 感情与人际 ④ 健康与需留意 ⑤ 关键月份提示 ⑥ 三条可执行的建议。
3. 涉及凶象时用「需注意 / 建议提前安排」表述，不作绝对化断言，不作医疗诊断。
4. 600–800 字，用小标题分段，不要堆术语。命理属传统术数，仅供参考。`;

function palaceLine(chart: ZiweiChart, branch: number, tag: string): string {
  const p = chart.palaces.find(x => x.branch === branch);
  if (!p) return `${tag}：—`;
  const stars = p.stars.length
    ? p.stars.map(s => `${s.name}${s.siHua ? `化${s.siHua}` : ''}${s.brightnessRaw ? `[${s.brightnessRaw}]` : ''}`).join('、')
    : '（空宫）';
  return `${tag}：${BRANCHES[branch]}宫 · ${p.name} · ${stars}${p.isEmpty ? ' · 借对宫论' : ''}`;
}

export async function POST(req: Request) {
  const g = await gate('fortune');
  if (g.blocked) return g.blocked;
  const blocked = await rateLimitOrResponse(req, `fortune:${g.uid || 'anon'}`, g.member ? 20 : 5);
  if (blocked) return blocked;

  const parsed = await parseBody<{ chart?: unknown; year?: unknown; focus?: unknown }>(req, 256_000);
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: parsed.status });
  const { chart, year } = parsed.body;
  if (!chart || !Array.isArray((chart as ZiweiChart).palaces) || (chart as ZiweiChart).palaces.length !== 12) {
    return Response.json({ error: '缺少有效的命盘数据' }, { status: 400 });
  }
  const c = chart as ZiweiChart;
  const y = Number(year);
  if (!Number.isInteger(y) || y < 1900 || y > 2100) {
    return Response.json({ error: '年份须为 1900–2100 之间的整数' }, { status: 400 });
  }
  const focusKey = String(parsed.body.focus || 'all');
  const focus = FOCUS_LABEL[focusKey] ? focusKey : 'all';

  const cfg = resolveProvider();
  if (!cfg) {
    return Response.json(
      { error: '服务端未配置模型 API Key，请在 .env.local 填写 DEEPSEEK_API_KEY 后重启服务' },
      { status: 500 },
    );
  }

  const sh = getLiuNianSiHua(y);
  const branch = getYearBranchIndex(y);
  const stem = getYearStemIndex(y);
  const virtualAge = y - c.birthInfo.year + 1;
  const dx = c.daXians?.[c.currentDaXianIndex];

  // 四化星在本命盘中的落宫
  const transformLines = (['禄', '权', '科', '忌'] as const).map(k => {
    const star = sh.transforms[k];
    const p = c.palaces.find(x => x.stars.some(s => s.name === star));
    return `化${k} ${star} → ${p ? `${BRANCHES[p.branch]}宫·${p.name}` : '本命盘未找到该星（按借宫/对宫意涵谨慎推断）'}`;
  });

  const systemContent = [
    SYSTEM_PROMPT,
    '',
    `【本命盘】`,
    chartBrief(c),
    '',
    `【${y} 年（${STEMS[stem]}${BRANCHES[branch]}年）流年盘面】`,
    `命主虚岁 ${virtualAge} 岁`,
    `年干 ${STEMS[stem]}：化禄 ${sh.transforms.禄}、化权 ${sh.transforms.权}、化科 ${sh.transforms.科}、化忌 ${sh.transforms.忌}`,
    ...transformLines,
    palaceLine(c, branch, '流年命宫'),
    palaceLine(c, (branch + 6) % 12, '对宫（迁移线）'),
    palaceLine(c, (branch + 4) % 12, '三合方一'),
    palaceLine(c, (branch + 8) % 12, '三合方二'),
    dx ? `所处大限：${dx.startAge}–${dx.endAge} 岁 · ${dx.palaceName}（${BRANCHES[dx.palaceBranch]}）` : '',
    '',
    `【本次侧重点】${FOCUS_LABEL[focus]}（其余维度仍要简要覆盖）`,
    '以上盘面数据是唯一依据；不得补充盘上不存在的星曜或宫位。',
  ].filter(Boolean).join('\n');

  const messages: ChatMessage[] = [
    { role: 'system', content: systemContent },
    { role: 'user', content: `请解读 ${y} 年的流年运势，侧重${FOCUS_LABEL[focus]}。按要求的六段结构输出。` },
  ];
  await g.record(true);

  return sseResponse(
    streamChat(cfg, messages, { temperature: 0.72, maxTokens: 2200, signal: req.signal }),
    { signal: req.signal },
  );
}
