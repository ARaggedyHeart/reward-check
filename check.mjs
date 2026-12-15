/** Public reward listings are observations, never payment instructions. */
const address = /^0x[0-9a-f]{40}$/i;
const taskId = /^0x[0-9a-f]{64}$/i;
const zeroAddress = '0x' + '0'.repeat(40);
const issueLink = /^https:\/\/github\.com\/[a-z\d][a-z\d-]*\/[a-z\d_.-]+\/issues\/[1-9]\d*$/i;
const assets = new Map([
  ['4217', ['Tempo', 'OUSD']],
  ['8453', ['Base', 'USDC']]
]);

function isCount(value) {
  return typeof value === 'string' && /^\d{1,78}$/.test(value) && BigInt(value) < (1n << 256n);
}

function decimal(units, places) {
  const full = String(BigInt(units)).padStart(places + 1, '0');
  const frac = full.slice(-places).replace(/0+$/, '');
  return full.slice(0, -places) + (frac && '.' + frac);
}

function result(state, reason, source = '', label = '') {
  return { state, reason, label, source };
}

function github({ issue, comments }) {
  const url = issue?.html_url;
  if (typeof url !== 'string' || !issueLink.test(url) || issue.pull_request ||
      !['open', 'closed'].includes(issue.state)) {
    return result('review', 'missing-or-invalid-issue');
  }
  // Narrow hint, never a settlement confirmation. Keep authors, transaction
  // strings and comment text out of the report.
  if (!Array.isArray(comments)) return result('review', 'comments-missing', url);
  const statement = comments.find(c =>
    ['OWNER', 'MEMBER'].includes(c?.author_association) &&
    typeof c.html_url === 'string' && c.html_url.startsWith(url + '#issuecomment-') &&
    /^\d+$/.test(c.html_url.slice((url + '#issuecomment-').length)) &&
    typeof c.body === 'string' &&
    /^(?:bounty\s+)?paid\s*:\s*\d+(?:\.\d+)?\s+USDC\b/i.test(c.body.trim())
  );
  if (statement) {
    return result('review', issue.state === 'closed' ?
      'closed-with-payment-note' : 'open-with-payment-note', statement.html_url);
  }
  if (issue.state === 'closed') return result('review', 'closed-payment-unknown', url);
  if (!Number.isSafeInteger(issue.comments) || issue.comments < 0 ||
      issue.comments !== comments.length ||
      comments.some(c => typeof c?.body !== 'string' || typeof c?.html_url !== 'string' ||
        !c.html_url.startsWith(url + '#issuecomment-'))) return result('review', 'incomplete-comments', url);
  return result('display', 'issue-open-only', url);
}

function taskmarket({ task, advertisedSymbol }) {
  if (typeof task?.id !== 'string' || !taskId.test(task.id)) return result('review', 'invalid-task-id');
  const source = 'https://taskmarket.dev/tasks/' + task.id;
  const chain = task.chainId;
  const asset = (typeof chain === 'string' || Number.isSafeInteger(chain)) && assets.get(String(chain));
  if (!asset) return result('review', 'unmapped-network', source);
  if (!isCount(task.reward)) return result('review', 'invalid-base-units', source);
  const [network, symbol] = asset;
  if ([task.tokenSymbol, task.paymentTokenSymbol, task.rewardSymbol].some(
      s => s != null && s !== symbol)) return result('review', 'source-asset-conflict', source);
  const label = decimal(task.reward, 6) + ' ' + symbol + ' on ' + network;
  if (advertisedSymbol !== symbol) {
    return result('review', advertisedSymbol ? 'wrong-asset' : 'missing-asset', source, label);
  }
  return result('display', 'asset-matches-only', source, label);
}

function verdikta({ jobId, status: s }, asOf, wallet) {
  if (!Number.isSafeInteger(jobId) || jobId <= 0) return result('review', 'invalid-job-id');
  const url = 'https://bounties.verdikta.org/api/jobs/' + jobId + '/onchain-status';
  if (s?.success !== true || s.bountyId !== jobId || s.linkage?.onChain !== true ||
      s.linkage?.state !== 'linked') return result('review', 'unconfirmed-link', url);
  const age = typeof s.fetchedAt === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(s.fetchedAt)
    ? asOf - Date.parse(s.fetchedAt) : NaN;
  if (!Number.isFinite(age) || age < 0 || age > 60_000) {
    return result('review', 'refresh-status', url);
  }
  if (s.status !== 'OPEN' || s.isAcceptingSubmissions !== true ||
      s.deadlinePassed !== false) return result('hold', 'window-not-confirmed-open', url);
  if (!Number.isSafeInteger(s.submissionDeadline) || !isCount(s.prepareCutoff)) {
    return result('review', 'check-deadline', url);
  }
  const now = Math.floor(asOf / 1000);
  if (now >= s.submissionDeadline || BigInt(now) >= BigInt(s.prepareCutoff)) {
    return result('hold', 'cutoff-reached', url);
  }
  if (!isCount(s.requiredPrepay)) return result('review', 'prepay-unknown', url);
  const label = decimal(s.requiredPrepay, 18) + ' ETH prepay';
  const target = s.targetHunter;
  if (target === null || target === zeroAddress) return result('display', 'no-wallet-reservation', url, label);
  if (typeof target !== 'string' || !address.test(target)) return result('review', 'reservation-unknown', url);
  if (wallet && target.toLowerCase() === wallet.toLowerCase()) {
    return result('display', 'target-matches-only', url, label);
  }
  return result('reserved', 'named-wallet-only', url, label);
}

const checks = new Map([['github', github], ['taskmarket', taskmarket], ['verdikta', verdikta]]);

export function check(rows, { asOf = Date.now(), wallet } = {}) {
  if (!Array.isArray(rows) || !Number.isSafeInteger(asOf)) throw new TypeError('Expected an array and a valid time');
  if (wallet !== undefined && (typeof wallet !== 'string' || !address.test(wallet) ||
      wallet === zeroAddress)) throw new TypeError('Expected a nonzero public EVM address');
  const ids = new Set();
  return rows.map(row => {
    const id = row?.id;
    const run = checks.get(row?.kind);
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9._/-]{0,95}$/i.test(id)) {
      return { id: '', ...result('review', 'invalid-record-id') };
    }
    if (ids.has(id)) return { id, ...result('review', 'repeat-record-id') };
    ids.add(id);
    return { id, ...(run ? run(row, asOf, wallet) : result('review', 'unsupported-source')) };
  });
}

// All exported fields are generated from bounded identifiers or trusted
// literals. No description, comment, free-text URL or address is exported.
export function csv(results) {
  const keys = ['id', 'state', 'reason', 'label', 'source'];
  function cell(text) {
    const s = String(text);
    const safe = /^[\s\u0000-\u001f]*[=+@-]/.test(s) ? "'" + s : s;
    return '"' + safe.replaceAll('"', '""') + '"';
  }
  return [keys.join(','), ...results.map(r => keys.map(k => cell(r[k])).join(','))].join('\r\n') + '\r\n';
}
