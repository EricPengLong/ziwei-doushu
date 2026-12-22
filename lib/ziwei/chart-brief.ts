/**
 * lib/ziwei/chart-brief —— 把 ZiweiChart 压缩成给大模型看的文字命盘
 *
 * 目标：token 经济 + 信息完整。十二宫、主星亮度四化、命身宫、五行局、
 * 四柱、大限全部保留，辅星杂曜合并成一行「其他星曜」以免 prompt 过长。
 */
import { BRANCHES, STEMS } from './constants';
import type { ZiweiChart, Palace } from './types';

function starLine(p: Palace): string {
  const stars = p.stars
    .map((s) => {
      const bright = s.brightnessRaw ? `[${s.brightnessRaw}]` : '';
      const hua = s.siHua ? `化${s.siHua}` : '';
      return `${s.name}${hua}${bright}`;
    })
    .join('、');
  return stars || '（空宫）';
}

function palaceLine(chart: ZiweiChart, p: Palace): string {
  const tags: string[] = [p.name];
  if (p.isMingGong) tags.push('命宫');
  if (p.isShenGong) tags.push('身宫');
  if (p.isEmpty) tags.push('空宫');
  if (p.borrowedFromName) tags.push(`借对宫${p.borrowedFromName}`);
  if (p.daXianAge) tags.push(`大限${p.daXianAge[0]}-${p.daXianAge[1]}岁`);
  if (p.isCurrentDaXian) tags.push('★当前大限');

  const self = p.selfSihua?.length
    ? `｜自化：${p.selfSihua.map((s) => `${s.starName}化${s.siHua}`).join('、')}`
    : '';

  return `${BRANCHES[p.branch]}${STEMS[p.stem]}｜${tags.slice(1).join('·') || ''}｜${starLine(p)}${self}`;
}

/** 生成命盘的结构化文字摘要（约 600–900 字） */
export function chartBrief(chart: ZiweiChart): string {
  const b = chart.birthInfo;
  const li = chart.lunarInfo;
  const gender = b.gender === 'male' ? '男' : '女';
  const hourName = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'][b.hour];

  const lines: string[] = [];
  lines.push(
    `公历 ${b.year}年${b.month}月${b.day}日 ${hourName}时 ${gender}命` +
      (b.city ? `，出生地 ${b.city}` : '') +
      (b.name ? `，姓名 ${b.name}` : ''),
  );
  lines.push(
    `农历 ${li.lunarYear}年${li.isLeapMonth ? '闰' : ''}${Math.abs(li.lunarMonth)}月${li.lunarDay}日｜` +
      `年柱 ${STEMS[li.yearStem]}${BRANCHES[li.yearBranch]}` +
      (li.fourPillars ? `｜四柱 ${li.fourPillars.join(' ')}` : ''),
  );
  lines.push(
    `五行局 ${chart.wuxingJuName}｜命宫在${BRANCHES[chart.mingGongBranch]}｜身宫在${BRANCHES[chart.shenGongBranch]}` +
      (chart.mingZhu ? `｜命主 ${chart.mingZhu}` : '') +
      (chart.shenZhu ? `｜身主 ${chart.shenZhu}` : '') +
      (chart.yinYangGender ? `｜${chart.yinYangGender}` : '') +
      `｜当前 ${chart.currentAge} 岁`,
  );

  // 命宫、身宫所在宫的星曜先行展开（解盘核心）
  const sorted = [...chart.palaces].sort((a, b2) => a.branch - b2.branch);
  lines.push('【十二宫】');
  for (const p of sorted) lines.push(palaceLine(chart, p));

  const cur = chart.daXians[chart.currentDaXianIndex];
  if (cur) {
    const sh = cur.siHua;
    lines.push(
      `【当前大限】${cur.startAge}-${cur.endAge}岁，${cur.palaceName}宫（${BRANCHES[cur.palaceBranch]}）` +
        (cur.stemName && sh
          ? `，宫干${cur.stemName}：化禄${sh.lu}、化权${sh.quan}、化科${sh.ke}、化忌${sh.ji}`
          : ''),
    );
  }

  return lines.join('\n');
}
