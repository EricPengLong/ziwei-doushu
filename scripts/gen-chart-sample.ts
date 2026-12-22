import { generateChart } from '../lib/ziwei/algorithm';
import { writeFileSync } from 'node:fs';

const chart = generateChart({ year: 1990, month: 6, day: 15, hour: 10, gender: 'male' });
const payload = {
  chart,
  messages: [{ role: 'user', content: '我的整体命格和事业方向如何？' }],
};
writeFileSync(new URL('./chart-sample.json', import.meta.url), JSON.stringify(payload));
console.log('已生成测试请求 JSON，命宫在', chart.mingGongBranch);
