'use client';

/**
 * 合盘图谱 —— 双方十二宫对照 + 关键宫位连线 + 结构契合度评分
 * 评分是本地演示口径（只比较命宫/夫妻宫主星、五行局、地支关系、四化），
 * 不构成命理结论；深度解读请看 AI 合盘分析。
 */
import { BRANCHES } from '@/lib/ziwei/constants';
import type { ZiweiChart, Palace } from '@/lib/ziwei/types';

interface Props {
  chartA: ZiweiChart;
  chartB: ZiweiChart;
  nameA?: string;
  nameB?: string;
}

const CELL_W = 68, CELL_H = 58, COLS = 4;
const LEFT_X = 20, RIGHT_X = 468, GRID_Y = 46;
const RIGHT_EDGE = LEFT_X + COLS * CELL_W;   // 292

const majorNames = (p?: Palace) => p?.stars.filter(s => s.type === 'major').map(s => s.name) || [];
const ming = (c: ZiweiChart) => c.palaces.find(p => p.branch === c.mingGongBranch);
const spouse = (c: ZiweiChart) => c.palaces.find(p => p.name.includes('夫妻'));
const inter = (a: string[], b: string[]) => a.filter(x => b.includes(x));

function scores(a: ZiweiChart, b: ZiweiChart) {
  const aMing = majorNames(ming(a)), bMing = majorNames(ming(b));
  const aSp = majorNames(spouse(a)), bSp = majorNames(spouse(b));
  const echo = inter(aMing, bSp).length + inter(bMing, aSp).length;
  const spouseSame = inter(aSp, bSp).length;
  const juSame = a.wuxingJu === b.wuxingJu;
  const diff = Math.abs(a.mingGongBranch - b.mingGongBranch) % 12;
  const branch = diff === 0 || diff === 6 ? 20 : (diff === 4 || diff === 8 ? 14 : 8);
  const aHua = a.palaces.flatMap(p => p.stars.filter(s => s.siHua).map(s => s.name));
  const bAll = b.palaces.flatMap(p => p.stars.map(s => s.name));
  const hua = inter(aHua, bAll).length > 0 ? 18 : 8;
  return [
    { label: '命宫 ↔ 对方夫妻宫', score: Math.min(20, echo * 10), note: echo ? `${echo} 处主星呼应` : '无直接呼应' },
    { label: '双方夫妻宫主星', score: Math.min(20, spouseSame * 10), note: spouseSame ? `${spouseSame} 颗相同主星` : '主星不同' },
    { label: '五行局', score: juSame ? 20 : 10, note: juSame ? `同为 ${a.wuxingJuName}` : `${a.wuxingJuName} / ${b.wuxingJuName}` },
    { label: '命宫地支关系', score: branch, note: diff === 0 ? '同宫' : diff === 6 ? '对宫' : (diff === 4 || diff === 8) ? '三合' : '一般' },
    { label: '四化星呼应', score: hua, note: hua > 8 ? '有四化星落入对方盘' : '无明显呼应' },
  ];
}

function Grid({ x, chart, title }: { x: number; chart: ZiweiChart; title: string }) {
  const spouseBranch = spouse(chart)?.branch;
  return (
    <g>
      <text x={x} y={30} style={{ fontSize: 13, fontWeight: 600, fill: 'var(--tx-0)' }}>{title}</text>
      {chart.palaces.map((p, i) => {
        const cx = x + (i % COLS) * CELL_W;
        const cy = GRID_Y + Math.floor(i / COLS) * CELL_H;
        const isMing = p.branch === chart.mingGongBranch;
        const isSpouse = p.branch === spouseBranch;
        const stars = majorNames(p).slice(0, 2).join('·') || '空宫';
        return (
          <g key={p.branch}>
            <rect x={cx + 2} y={cy + 2} width={CELL_W - 4} height={CELL_H - 4} rx={6}
              fill={isMing ? 'var(--bg-2)' : 'var(--bg-1)'}
              stroke={isMing ? 'var(--ac)' : isSpouse ? '#2f7fbf' : 'var(--bdr-med)'}
              strokeWidth={isMing || isSpouse ? 1.8 : 1} />
            <text x={cx + 8} y={cy + 17} style={{ fontSize: 10, fill: 'var(--tx-3)' }}>
              {BRANCHES[p.branch]} · {p.name.replace('宫', '')}
            </text>
            <text x={cx + 8} y={cy + 36} style={{ fontSize: 11, fill: isMing ? 'var(--ac)' : 'var(--tx-0)' }}>
              {stars.length > 7 ? stars.slice(0, 7) : stars}
            </text>
          </g>
        );
      })}
    </g>
  );
}

function cellCenter(x: number, branch: number) {
  return {
    x: x + (branch % COLS) * CELL_W + CELL_W / 2,
    y: GRID_Y + Math.floor(branch / COLS) * CELL_H + CELL_H / 2,
  };
}

function curve(fromY: number, toY: number, reverse = false) {
  const mid = (RIGHT_EDGE + RIGHT_X) / 2;
  return reverse
    ? `M ${RIGHT_X} ${fromY} C ${mid} ${fromY}, ${mid} ${toY}, ${RIGHT_EDGE} ${toY}`
    : `M ${RIGHT_EDGE} ${fromY} C ${mid} ${fromY}, ${mid} ${toY}, ${RIGHT_X} ${toY}`;
}

export default function HemingMap({ chartA, chartB, nameA = '甲方', nameB = '乙方' }: Props) {
  const list = scores(chartA, chartB);
  const total = list.reduce((s, x) => s + x.score, 0);
  const aMingB = cellCenter(LEFT_X, chartA.mingGongBranch).y;
  const bSpouseY = cellCenter(RIGHT_X, spouse(chartB)?.branch ?? 0).y;
  const bMingY = cellCenter(RIGHT_X, chartB.mingGongBranch).y;
  const aSpouseY = cellCenter(LEFT_X, spouse(chartA)?.branch ?? 0).y;
  const mid = (RIGHT_EDGE + RIGHT_X) / 2;

  return (
    <div style={{
      background: 'var(--bg-card)', border: '1px solid var(--bdr)',
      borderRadius: 14, padding: 18, marginTop: 16,
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 8 }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--tx-0)' }}>✦ 合盘图谱 · 十二宫对照</div>
        <div style={{ fontSize: 12, color: 'var(--ac)' }}>
          结构契合度 {total} / 100 · {'★'.repeat(Math.round(total / 20))}{'☆'.repeat(5 - Math.round(total / 20))}
        </div>
      </div>
      <div style={{ fontSize: 11, color: 'var(--tx-3)', margin: '6px 0 10px', lineHeight: 1.7 }}>
        金框为命宫、蓝框为夫妻宫；连线表示「我方命宫 ↔ 对方夫妻宫」的呼应。评分为本地结构对比，仅供娱乐参考。
      </div>

      <div style={{ width: '100%', overflowX: 'auto' }}>
        <svg viewBox="0 0 760 250" style={{ width: '100%', minWidth: 620, display: 'block' }}>
          {/* 连线（画在网格下层） */}
          <path d={curve(aMingB, bSpouseY)} fill="none" stroke="var(--ac)" strokeWidth={1.8} opacity={0.8} />
          <path d={curve(bMingY, aSpouseY, true)} fill="none" stroke="#2f7fbf" strokeWidth={1.8} opacity={0.75} />
          <path d={curve(aMingB, bMingY)} fill="none" stroke="var(--tx-3)" strokeWidth={1} strokeDasharray="4 4" opacity={0.5} />
          <circle cx={mid} cy={(aMingB + bSpouseY) / 2} r={3} fill="var(--ac)" />
          <text x={mid} y={(aMingB + bSpouseY) / 2 - 8} textAnchor="middle"
            style={{ fontSize: 10, fill: 'var(--tx-2)' }}>命 ↔ 夫</text>

          <Grid x={LEFT_X} chart={chartA} title={nameA} />
          <Grid x={RIGHT_X} chart={chartB} title={nameB} />
        </svg>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '8px 20px', marginTop: 14 }}>
        {list.map(s => (
          <div key={s.label}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, color: 'var(--tx-2)', marginBottom: 4 }}>
              <span>{s.label}</span>
              <span style={{ color: 'var(--tx-3)' }}>{s.note}</span>
            </div>
            <div style={{ height: 5, borderRadius: 3, background: 'var(--bg-2)', overflow: 'hidden' }}>
              <div style={{
                width: `${(s.score / 20) * 100}%`, height: '100%',
                background: 'var(--ac)', borderRadius: 3,
              }} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
