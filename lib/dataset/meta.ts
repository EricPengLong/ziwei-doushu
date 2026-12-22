/**
 * 解读数据集的纯常量与键规则（前后端共用，不含任何 Node 专属依赖）
 */
export const DATASET_TAG = 'v4.0-13d';

export const TOPIC_KEYS = [
  'overview', 'personality', 'love', 'career', 'wealth', 'health', 'family',
  'children', 'move', 'friends', 'home', 'spirit', 'parents',
] as const;

export type TopicKey = (typeof TOPIC_KEYS)[number];

export const TOPIC_LABELS: Record<TopicKey, string> = {
  overview: '命格总览',
  personality: '性格特质',
  love: '感情婚姻',
  career: '事业功名',
  wealth: '财运',
  health: '健康',
  family: '家庭',
  children: '子女',
  move: '迁移外出',
  friends: '交友',
  home: '田宅',
  spirit: '精神心性',
  parents: '父母',
};

/** 六亲维度：README 说明斗数批六亲有局限，界面需附提示 */
export const RELATIVE_TOPICS: TopicKey[] = ['family', 'children', 'parents'];

export const HOUR_NAMES = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];

/** 由出生信息生成数据集键：YYYY-MM-DD-时辰序号-性别 */
export function makeKey(b: {
  year: number; month: number; day: number; hour: number; gender: string;
}): string {
  const p = (n: number, w: number) => String(n).padStart(w, '0');
  return `${p(b.year, 4)}-${p(b.month, 2)}-${p(b.day, 2)}-${b.hour}-${b.gender}`;
}
