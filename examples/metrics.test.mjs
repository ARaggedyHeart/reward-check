import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync, readdirSync, rmSync, mkdirSync } from 'node:fs';

const script = fileURLToPath(new URL('./metrics.mjs', import.meta.url));
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'reward-check-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const target = join(dir, 'reward_check.prom');
  const run = input => spawnSync(process.execPath, [script, dir], { input, encoding: 'utf8' });
  return { dir, target, run, read: () => readFileSync(target, 'utf8') };
}

test('ten thousand row IDs produce four counts and one success gauge', t => {
  const { dir, run, read } = fixture(t);
  const input = Array.from({ length: 10_000 }, (_, i) => ({ id: 'hidden-' + i }));
  const before = Math.floor(Date.now() / 1000);
  assert.equal(run(JSON.stringify(input)).status, 0);
  const text = read();
  assert.ok(text.endsWith('\n') && !text.includes('hidden-'));
  assert.deepEqual(readdirSync(dir), ['reward_check.prom']);
  const values = text.split('\n').filter(l => l && !l.startsWith('#'));
  assert.equal(values.length, 5);
  assert.deepEqual(values.slice(0, 4), ['display', 'hold', 'reserved', 'review'].map(
    s => 'reward_check_records{state="' + s + '"} ' + (s === 'review' ? 10000 : 0)));
  const seconds = Number(values[4].split(' ')[1]);
  assert.ok(seconds >= before && seconds <= Math.floor(Date.now() / 1000));
});

test('bad input preserves the old snapshot, an empty array publishes zeroes', t => {
  const { run, read } = fixture(t);
  assert.equal(run('[{}]').status, 0);
  const first = read();
  assert.match(first, /state="review"} 1\n/);
  for (const bad of ['{sentinel', '{"sentinel":true}']) {
    const fail = run(bad);
    assert.equal(fail.status, 2);
    assert.ok(!fail.stderr.includes('sentinel'));
    assert.equal(read(), first);
  }
  assert.equal(run('[]').status, 0);
  assert.equal(read().match(/} 0\n/g).length, 4);
});

test('an unsuccessful rename removes the staging file', t => {
  const { dir, target, run } = fixture(t);
  mkdirSync(target);
  assert.equal(run('[]').status, 2);
  assert.deepEqual(readdirSync(dir), ['reward_check.prom']);
});
