// `pnpm -F @portfolio/web size`: gzipped size of the JavaScript the prerendered index.html loads, against the 130 KB budget.
// Run after `pnpm -F @portfolio/web build`.
import { fileURLToPath } from 'node:url';
import { measure } from '../test-support/size.ts';

const report = measure(fileURLToPath(new URL('../build/client/', import.meta.url)));
const kb = (n: number) => `${(n / 1024).toFixed(1)} KB`;
for (const f of report.files) console.log(`${kb(f.gzipBytes).padStart(9)}  ${f.path}`);
console.log(`${kb(report.totalBytes).padStart(9)}  total gzipped (budget ${kb(report.budgetBytes)})`);
if (!report.ok) {
  console.error(report.files.length === 0 ? 'No scripts found in build/client/index.html: build first.' : 'Over the initial JS budget.');
  process.exit(1);
}
