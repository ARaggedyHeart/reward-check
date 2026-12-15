// One writer per directory. The reader needs permission to read the new file.
import { readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { check } from '../check.mjs';

function render(results) {
  const counts = new Map(['display', 'hold', 'reserved', 'review'].map(s => [s, 0]));
  for (const { state } of results) {
    if (!counts.has(state)) throw new Error('Unrecognized state');
    counts.set(state, counts.get(state) + 1);
  }
  return [
    '# HELP reward_check_records Records in the latest completed check by state.',
    '# TYPE reward_check_records gauge',
    ...Array.from(counts, ([state, count]) =>
      'reward_check_records{state="' + state + '"} ' + count),
    '# HELP reward_check_last_success_timestamp_seconds Unix time at completion of the last check.',
    '# TYPE reward_check_last_success_timestamp_seconds gauge',
    'reward_check_last_success_timestamp_seconds ' + Math.floor(Date.now() / 1000),
    ''
  ].join('\n');
}

function publish(dir, text) {
  const target = join(dir, 'reward_check.prom');
  const tmp = target + '.' + randomUUID() + '.tmp';
  writeFileSync(tmp, text, { flag: 'wx', mode: 0o640 });
  try {
    renameSync(tmp, target);
  } catch (error) {
    unlinkSync(tmp);
    throw error;
  }
}

try {
  if (process.argv.length !== 3 || !process.argv[2]) throw new Error();
  const records = JSON.parse(readFileSync(0, 'utf8'));
  publish(process.argv[2], render(check(records)));
} catch {
  console.error('Snapshot failed. Usage: node examples/metrics.mjs DIRECTORY < records.json');
  process.exitCode = 2;
}
