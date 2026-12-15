import { check } from '../check.mjs';

const url = 'https://github.com/example/demo/issues/7';
const issue = { html_url: url, state: 'open', comments: 4 };
const comment = id => ({
  html_url: url + '#issuecomment-' + id,
  author_association: 'NONE',
  body: 'Thanks for the update.'
});
const page1 = [101, 102].map(comment);
const page2 = [102, 104].map(comment);
const replay = (id, second) => ({
  id, kind: 'github', issue, comments: [...page1, ...second]
});

const rows = [
  replay('overlap', page2),
  replay('complete', [103, 104].map(comment)),
  replay('payment', [
    { ...comment(103), author_association: 'OWNER', body: 'Paid: 50 USDC' },
    comment(104)
  ])
];

for (const row of rows) {
  const count = row.comments.length;
  const unique = new Set(row.comments.map(c => c.html_url)).size;
  const [result] = check([row]);
  console.log(row.id, count, unique, result.reason);
}
