/**
 * 可玩性内核：命格标签、每日一签、缘分匹配、成就徽章。
 * 全部为确定性纯函数（同一命盘 + 同一天永远得到同一结果），不消耗 AI 额度。
 */
import { BRANCHES } from './constants';
import type { ZiweiChart, BirthInfo } from './types';
import type { Vault } from '@/lib/vault/types';

const MAJOR_STARS = [
  '紫微', '天机', '太阳', '武曲', '天同', '廉贞', '天府', '太阴',
  '贪狼', '巨门', '天相', '天梁', '七杀', '破军',
];

const TAG_POOL: Record<string, string[]> = {
  紫微: ['天生统筹者', '自带主角光环', '不轻易服人'],
  天机: ['点子制造机', '心思转得比嘴快', '善谋略'],
  太阳: ['人群里的光', '愿意扛事', '不善藏锋'],
  武曲: ['行动派', '把安全感攥在手里', '硬骨头'],
  天同: ['松弛感满格', '情绪疗愈体质', '福气在后头'],
  廉贞: ['爱憎分明', '边界感很强', '有股不服输的劲'],
  天府: ['稳盘型选手', '会守也会攒', '天生的管理位'],
  太阴: ['细节感知力', '慢热但长情', '夜猫子灵感'],
  贪狼: ['多才多艺', '社交场磁场', '永远有新兴趣'],
  巨门: ['提问比回答多', '看问题很准', '靠表达吃饭'],
  天相: ['体面担当', '天生的协调者', '重承诺'],
  天梁: ['老灵魂', '愿意兜底', '遇事反而冷静'],
  七杀: ['说干就干', '不喜被安排', '抗压体质'],
  破军: ['破旧立新', '不惧重来', '讨厌一成不变'],
};

/** 稳定哈希，用于确定性抽取 */
function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function pick<T>(arr: T[], seed: number): T {
  return arr[seed % arr.length];
}

export interface ChartTag { text: string; kind: 'star' | 'element' | 'palace' | 'special' }

/** 从命盘生成 4–6 个可分享的「人设标签」 */
export function chartTags(chart: ZiweiChart): ChartTag[] {
  const out: ChartTag[] = [];
  const ming = chart.palaces?.find(p => p.isMingGong);
  const majors = (ming?.stars || [])
    .map(s => s.name)
    .filter(n => MAJOR_STARS.includes(n));

  const seed = hash(`${chart.birthInfo.year}-${chart.birthInfo.month}-${chart.birthInfo.day}-${chart.birthInfo.hour}-${chart.birthInfo.gender}`);
  for (const star of majors.slice(0, 2)) {
    out.push({ text: star, kind: 'star' });
    const pool = TAG_POOL[star] || [];
    if (pool.length) out.push({ text: pick(pool, seed + star.length), kind: 'star' });
  }
  if (!majors.length) {
    out.push({ text: '命宫空宫', kind: 'special' });
    out.push({ text: '借星发光 · 可塑性极高', kind: 'special' });
  }
  out.push({ text: chart.wuxingJuName || '五行局', kind: 'element' });
  out.push({
    text: `命宫在${BRANCHES[chart.mingGongBranch] || '—'}`,
    kind: 'palace',
  });
  if (majors.some(s => ['七杀', '破军', '贪狼'].includes(s))) {
    out.push({ text: '杀破狼格 · 不喜欢一眼望到头', kind: 'special' });
  } else if (majors.some(s => ['紫微', '天府', '天相'].includes(s))) {
    out.push({ text: '稳局型 · 越到关键越靠得住', kind: 'special' });
  }
  return out.slice(0, 6);
}

const YI = [
  '把拖了三天的事先做五分钟', '主动联系一个久未说话的人', '整理书桌或手机相册',
  '把想法写下来而不是只在脑子里转', '给自己留一段不被打断的时间', '走一段没走过的路',
  '把一句想说的话说出口', '早睡一小时', '拒绝一件并不想做的事',
];
const JI = [
  '在情绪上头时做决定', '反复刷同一条消息', '替别人承担不属于你的责任',
  '为了合群勉强答应', '把「以后再说」当计划', '熬夜复盘白天的一句话',
];
const COLORS = ['月白', '竹青', '琥珀金', '黛蓝', '藕荷', '赭石', '霜灰', '朱砂'];
const OMENS = [
  '今天适合慢一点，答案会在你松手的时候出现。',
  '你惦记的那件事，其实只差一次开口。',
  '别急着证明自己，站稳比说赢更有用。',
  '有一点不确定是好事，它说明你在往前走。',
  '今天的好运藏在你原本想跳过的小事里。',
  '把注意力从「别人怎么看」收回到「我想怎么做」。',
];

export interface DailySign {
  day: string;
  score: number;
  yi: string;
  ji: string;
  color: string;
  omen: string;
}

/** 每天一签：同一人同一天恒定，隔天自动换新 */
export function dailySign(chartKey: string, day: string): DailySign {
  const h = hash(`${chartKey}:${day}`);
  return {
    day,
    score: 62 + (h % 37),
    yi: pick(YI, h >>> 3),
    ji: pick(JI, h >>> 7),
    color: pick(COLORS, h >>> 11),
    omen: pick(OMENS, h >>> 13),
  };
}

export interface CompatResult {
  total: number;
  dims: { label: string; score: number }[];
  headline: string;
  note: string;
}

/** 缘分卡：基于年支三合/六合、命宫地支、五行局的本地演示口径 */
export function compatScore(a: BirthInfo, b: BirthInfo): CompatResult {
  const seed = hash(`${a.year}-${a.month}-${a.day}-${a.hour}-${a.gender}|${b.year}-${b.month}-${b.day}-${b.hour}-${b.gender}`);
  const branchA = (a.year - 4) % 12;
  const branchB = (b.year - 4) % 12;
  const diff = Math.abs(branchA - branchB);
  const liuHe = diff === 6;
  const sanHe = diff === 4 || diff === 8;
  const base = liuHe ? 88 : sanHe ? 82 : diff % 2 === 0 ? 74 : 70;
  const jitter = (seed % 11) - 5;
  const dims = [
    { label: '默契度', score: Math.min(98, base + jitter) },
    { label: '互补性', score: Math.min(98, base - 6 + ((seed >>> 2) % 15)) },
    { label: '生活节奏', score: Math.min(98, 66 + ((seed >>> 4) % 27)) },
    { label: '沟通顺畅', score: Math.min(98, 68 + ((seed >>> 6) % 25)) },
    { label: '长期稳定', score: Math.min(98, (liuHe || sanHe ? 80 : 68) + ((seed >>> 8) % 16)) },
  ];
  const total = Math.round(dims.reduce((s, d) => s + d.score, 0) / dims.length);
  return {
    total,
    dims,
    headline: liuHe ? '六合相照 · 一见面就省心' : sanHe ? '三合同行 · 越处越顺' : '各有节奏 · 磨合出默契',
    note: '缘分为娱乐向演示口径，只作相处话题，不构成任何现实判断。',
  };
}

export interface Badge { id: string; label: string; desc: string; earned: boolean }

/** 成就徽章：把「回访」变成看得见的收集进度 */
export function badges(vault: Vault): Badge[] {
  const charts = Object.keys(vault.charts || {}).length;
  const ai = (vault.events || []).filter(e => e.kind === 'ai').length;
  const fortune = (vault.events || []).filter(e => e.kind === 'fortune').length;
  const shares = (vault.events || []).filter(e => e.kind === 'share').length;
  const checkins = (vault.events || []).filter(e => e.kind === 'checkin').length;
  return [
    { id: 'first', label: '初识命盘', desc: '保存第 1 张命盘', earned: charts >= 1 },
    { id: 'collector', label: '档案收藏家', desc: '保存 5 张命盘', earned: charts >= 5 },
    { id: 'asker', label: '十问不倦', desc: '完成 10 次 AI 解读', earned: ai >= 10 },
    { id: 'time', label: '时间的朋友', desc: '生成 3 份流年简报', earned: fortune >= 3 },
    { id: 'social', label: '分享达人', desc: '生成 3 个公开分享', earned: shares >= 3 },
    { id: 'streak7', label: '七日不辍', desc: '连续签到 7 天', earned: (vault.streak || 0) >= 7 },
    { id: 'streak30', label: '月度常客', desc: '累计签到 30 天', earned: checkins >= 30 },
    { id: 'points', label: '积分新星', desc: '累积 100 积分', earned: (vault.points || 0) >= 100 },
  ];
}
