import { readFileSync } from 'node:fs';
import { check, csv } from './check.mjs';

const args = process.argv.slice(2);
const help = 'node cli.mjs [--csv] [--as-of ISO-UTC] [--flag] < records.json';
try {
  const opt = {};
  let table = false;
  let flag = false;
  while (args.length) {
    const a = args.shift();
    if (a === '--help') { console.log(help); process.exit(0); }
    else if (a === '--csv') table = true;
    else if (a === '--flag') flag = true;
    else if (a === '--as-of') {
      const t = args.shift();
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(t)) throw new Error();
      opt.asOf = Date.parse(t);
    } else throw new Error();
  }
  const rows = check(JSON.parse(readFileSync(0, 'utf8')), opt);
  process.stdout.write(table ? csv(rows) : JSON.stringify(rows, null, 2) + '\n');
  if (flag && rows.some(r => r.state !== 'display')) process.exitCode = 1;
} catch {
  console.error('Invalid input or arguments. Use ' + help);
  process.exitCode = 2;
}
