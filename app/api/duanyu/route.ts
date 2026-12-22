import { NextResponse } from 'next/server';
import {
  availableYears, lookupReading, lastReaderError, makeKey,
  DATASET_TAG, TOPIC_KEYS, TOPIC_LABELS, type TopicKey,
} from '@/lib/dataset/reader';
import { rateLimitOrResponse, parseBody } from '@/lib/server/guard';
import { requestContext } from '@/lib/server/context';
import { resolveMember } from '@/lib/server/entitlement';
import { checkQuota, recordApi, QUOTAS } from '@/lib/server/stats';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 免费用户可看全文的维度；其余维度给 140 字试读 */
const FREE_TOPICS: TopicKey[] = ['overview', 'personality', 'career'];
const PREVIEW_CHARS = 140;

interface Query {
  year?: number | string;
  month?: number | string;
  day?: number | string;
  hour?: number | string;
  gender?: string;
  key?: string;
  birthInfo?: {
    year: number; month: number; day: number; hour: number; gender: string;
  };
  topic?: string;
}

function normalize(q: Query): { key: string | null; error?: string } {
  if (q.key && /^\d{4}-\d{2}-\d{2}-\d{1,2}-(male|female)$/.test(q.key)) {
    // 直接传 key 时也要校验年份，否则会绕过范围检查并白跑一次 zstd 解压
    const y = Number(q.key.slice(0, 4));
    if (!availableYears().includes(y)) {
      return { key: null, error: `年份 ${y} 的解读数据集未下载（已下载 ${availableYears()[0]}–${availableYears().at(-1)}）` };
    }
    return { key: q.key };
  }
  const b = q.birthInfo || q;
  const y = Number(b.year), m = Number(b.month), d = Number(b.day), h = Number(b.hour);
  const g = String(b.gender || '');
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d) || !Number.isInteger(h)) {
    return { key: null, error: '缺少或无效的出生信息（year/month/day/hour/gender）' };
  }
  if (m < 1 || m > 12 || d < 1 || d > 31 || h < 0 || h > 11) {
    return { key: null, error: '日期或时辰序号越界（时辰为 0–11）' };
  }
  if (g !== 'male' && g !== 'female') {
    return { key: null, error: '性别须为 male 或 female' };
  }
  if (!availableYears().includes(y)) {
    return { key: null, error: `年份 ${y} 的解读数据集未下载（已下载 ${availableYears()[0]}–${availableYears().at(-1)}）` };
  }
  return { key: makeKey({ year: y, month: m, day: d, hour: h, gender: g }) };
}

/** 按权益裁剪断语正文：会员全文，免费用户 3 维全文 + 其余试读 */
function applyMemberGate(
  topics: Record<TopicKey, string>,
  member: boolean,
): { topics: Record<TopicKey, string>; lockedTopics: TopicKey[] } {
  if (member) return { topics, lockedTopics: [] };
  const lockedTopics = TOPIC_KEYS.filter(k => !FREE_TOPICS.includes(k));
  const gated = {} as Record<TopicKey, string>;
  for (const k of TOPIC_KEYS) {
    gated[k] = lockedTopics.includes(k)
      ? `${(topics[k] || '').slice(0, PREVIEW_CHARS)}…`
      : topics[k];
  }
  return { topics: gated, lockedTopics };
}

async function handle(req: Request, q: Query) {
  const blocked = await rateLimitOrResponse(req, 'duanyu', 60);
  if (blocked) return blocked;

  // 统一身份：云同步账号登录后也要享受会员全文与账号级每日配额，
  // 不能只认本机账号会话（否则会员拿到的是 3 维试读版）。
  const { ctx } = await requestContext();
  const { uid, owner } = ctx;
  const member = await resolveMember(owner, uid);
  const quota = await checkQuota(owner, 'duanyu', member);
  if (!quota.ok) {
    return NextResponse.json({
      error: `今日「13 维断语」免费额度 ${quota.limit} 次已用完，开通会员可提升至 ${QUOTAS.duanyu.member} 次`,
      quota, upgrade: !member,
    }, { status: 429 });
  }

  const { key, error } = normalize(q);
  if (!key) return NextResponse.json({ error, years: availableYears() }, { status: 400 });
  const reading = await lookupReading(key);
  if (!reading) {
    await recordApi('duanyu', owner, false);
    return NextResponse.json(
      // 数据集读取器的底层错误（路径 / zstd 报错）不回显，只写服务端日志
      { error: `未找到该命盘的解读${lastReaderError() ? '（数据集暂不可用，请稍后重试）' : '：数据集中无此记录'}`, key, source: DATASET_TAG },
      { status: 404 },
    );
  }
  await recordApi('duanyu', owner, true);

  const gated = applyMemberGate(reading.topics, member);
  const common = {
    key: reading.key,
    source: reading.source,
    mainStar: reading.mainStar,
    member,
    lockedTopics: gated.lockedTopics,
    freeTopics: FREE_TOPICS,
    totalChars: reading.totalChars,
    quota: { used: quota.used + 1, limit: quota.limit },
  };

  if (q.topic && TOPIC_KEYS.includes(q.topic as TopicKey)) {
    const t = q.topic as TopicKey;
    return NextResponse.json({
      ...common,
      topic: t,
      label: TOPIC_LABELS[t],
      text: gated.topics[t],
      chars: member ? (reading.charCounts[t] || 0) : gated.topics[t].length,
      locked: gated.lockedTopics.includes(t),
    });
  }
  return NextResponse.json({
    ...common,
    topics: gated.topics,
    charCounts: reading.charCounts,
    labels: TOPIC_LABELS,
    note: '数据来自 CC BY 4.0 的 v4.0 解读数据集，按排盘引擎确定性生成；其中引用的倪师原话不在数据授权范围内。',
  });
}

export async function GET(req: Request) {
  const u = new URL(req.url);
  return handle(req, {
    key: u.searchParams.get('key') || undefined,
    year: u.searchParams.get('year') || undefined,
    month: u.searchParams.get('month') || undefined,
    day: u.searchParams.get('day') || undefined,
    hour: u.searchParams.get('hour') || undefined,
    gender: u.searchParams.get('gender') || undefined,
    topic: u.searchParams.get('topic') || undefined,
  });
}

export async function POST(req: Request) {
  const parsed = await parseBody<Query>(req);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  return handle(req, parsed.body);
}
