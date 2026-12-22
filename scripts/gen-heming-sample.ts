import { generateChart } from '../lib/ziwei/algorithm';
import { writeFileSync } from 'node:fs';

const chartA = generateChart({ year: 1990, month: 6, day: 15, hour: 10, gender: 'male' });
const chartB = generateChart({ year: 1992, month: 3, day: 8, hour: 5, gender: 'female' });
writeFileSync(
  new URL('./heming-sample.json', import.meta.url),
  JSON.stringify({ chartA, chartB }),
);
console.log('已生成合盘测试请求');
