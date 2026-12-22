import { generateChart } from '../lib/ziwei/algorithm';

const chart = generateChart({ year: 1990, month: 6, day: 15, hour: 10, gender: 'male' });
console.log('命宫地支:', chart.mingGongBranch);
for (const p of chart.palaces) {
  const stars = p.stars.map(s => s.name + (s.siHua ? `(${s.siHua})` : '')).join(' ');
  console.log(`${p.branch}宫: ${stars || '（无主星）'}`);
}
