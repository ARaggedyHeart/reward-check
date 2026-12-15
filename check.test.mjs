import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { check, csv } from './check.mjs';

const data = readFileSync(new URL('./samples/records.json', import.meta.url), 'utf8');
const [gh, tm, v] = JSON.parse(data);
const asOf = Date.parse('2026-01-01T00:00:10Z');
const run = (row, opt = {}) => check([row], { asOf, ...opt })[0];
const task = (patch, symbol = 'USDC') => run({ ...tm, advertisedSymbol: symbol, task: { ...tm.task, ...patch } });
const status = (patch, opts) => run({ ...v, status: { ...v.status, ...patch } }, opts);

test('the three examples flag distinct problems without asserting payment', () => {
  const report = check([gh, tm, v], { asOf });
  assert.deepEqual(report.map(r => r.reason), ['closed-with-payment-note', 'wrong-asset', 'named-wallet-only']);
  assert.equal(report[1].label, '4.75 OUSD on Tempo');
  assert.equal(report[2].label, '0.000123 ETH prepay');
});
test('a closure alone says nothing about payment', () => {
  for (const patch of [{ author_association: 'NONE' }, { body: 'Paid: my share?' },
      { html_url: gh.issue.html_url + '1#issuecomment-99' }, { html_url: 'https://example.net' }]) {
    const row = run({ ...gh, comments: [{ ...gh.comments[0], ...patch }] });
    assert.equal(row.reason, 'closed-payment-unknown');
  }
  assert.equal(run({ ...gh, issue: undefined }).reason, 'missing-or-invalid-issue');
});
test('reopened issues and incomplete reads go to review', () => {
  const open = { ...gh, issue: { ...gh.issue, state: 'open' } };
  assert.equal(run(open).reason, 'open-with-payment-note');
  assert.equal(run({ ...open, comments: [] }).reason, 'incomplete-comments');
  assert.equal(run({ ...open, comments: null }).state, 'review');
  assert.equal(run({ ...open, comments: [], issue: { ...open.issue, comments: 0 } }).state, 'display');
});
test('duplicate listings are identified by their upstream record ID, not issue URL', () => {
  const out = check([gh, { ...gh, id: 'other-reward' }, gh]);
  assert.equal(out[1].reason, out[0].reason);
  assert.equal(out[2].reason, 'repeat-record-id');
});
test('only an exact integer amount on a recognized network can get a label', () => {
  assert.equal(task({ chainId: '8453', reward: '1' }).label, '0.000001 USDC on Base');
  assert.equal(task({ reward: '1234567890123456789' }, 'OUSD').label, '1234567890123.456789 OUSD on Tempo');
  assert.equal(task({ chainId: 1 }).label, '');
  assert.equal(task({ chainId: [4217] }).label, '');
  for (const reward of [0.1, null, '-5', '12e6', '1.2', '', String(2n**256n)]) {
    assert.equal(task({ reward }).reason, 'invalid-base-units');
  }
  assert.equal(task({ tokenSymbol: 'USDC' }).reason, 'source-asset-conflict');
});
test('unknowns and stale snapshots never become open listings', () => {
  for (const patch of [{ success: false }, { linkage: { onChain: false } },
    { bountyId: 90002 }, { targetHunter: undefined }, { targetHunter: '' },
    { requiredPrepay: undefined }, { fetchedAt: null }, { prepareCutoff: null }]) {
    assert.equal(status(patch).state, 'review');
  }
  assert.equal(status({}, { asOf: asOf + 51_000 }).reason, 'refresh-status');
  assert.equal(status({}, { asOf: asOf - 11_000 }).reason, 'refresh-status');
  assert.equal(status({ isAcceptingSubmissions: false }).state, 'hold');
  assert.equal(status({ prepareCutoff: String(asOf / 1000) }).state, 'hold');
  assert.equal(status({ submissionDeadline: asOf / 1000 }).state, 'hold');
});
test('wallet comparison is optional, local, and case-insensitive', () => {
  const wallet = v.status.targetHunter.replace('abc', 'ABC');
  const match = status({}, { wallet });
  assert.equal(match.reason, 'target-matches-only');
  assert.ok(!JSON.stringify(match).includes(wallet));
  assert.equal(status({ targetHunter: null }).state, 'display');
  assert.equal(status({ targetHunter: '0x' + '0'.repeat(40) }).state, 'display');
  assert.equal(status({}, { wallet: '0x' + 'f'.repeat(40) }).state, 'reserved');
  assert.throws(() => status({}, { wallet: 'not-an-address' }), TypeError);
});
test('CSV contains fixed fields and neutralizes formula-like input', () => {
  const rows = check([{ id: '=1+2' }, null, { id: 'kept', kind: 'toString' }]);
  assert.equal(rows[2].reason, 'unsupported-source');
  assert.ok(!csv(rows).includes('=1+2'));
  assert.ok(csv([{ ...rows[2], label: '  =1,"a"' }]).includes("\u0022'  =1,\u0022\u0022a\u0022\u0022\u0022"));
});
test('CLI gives stable exit codes and does not echo invalid input', () => {
  const path = fileURLToPath(new URL('./cli.mjs', import.meta.url));
  const exec = (args, input = data) => spawnSync(process.execPath, [path, ...args], { input, encoding: 'utf8' });
  assert.equal(exec(['--csv']).status, 0);
  assert.equal(exec(['--flag', '--as-of', new Date(asOf).toISOString()]).status, 1);
  const bad = exec([], 'not-public');
  assert.equal(bad.status, 2);
  assert.ok(!bad.stderr.includes('not-public'));
  assert.equal(exec(['--as-of', 'today']).status, 2);
});

test('overlapping pages and malformed anchors cannot satisfy a comment count', () => {
  const issue = { ...gh.issue, state: 'open', comments: 2 };
  const entry = n => ({ html_url: issue.html_url + '#issuecomment-' + n, body: 'ok' });
  const result = comments => run({ ...gh, issue, comments }).reason;
  for (const n of ['1', '01', '', '0', '2/edit', '2?query', ' 2']) {
    assert.equal(result([entry(1), entry(n)]), 'incomplete-comments');
  }
  assert.equal(result([entry(1), entry(2)]), 'issue-open-only');
  assert.equal(result([entry('9007199254740992'), entry('9007199254740993')]), 'issue-open-only');
  assert.equal(result([entry(99), gh.comments[0]]), 'open-with-payment-note');
  assert.equal(result([gh.comments[0], entry(99)]), 'open-with-payment-note');
});
