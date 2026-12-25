/* Finding text on a page image. A page comes with its words in reading order and a box for each,
   in thousandths of the page: { words: ["From", ...], boxes: [[x0, y0, x1, y1], ...], paras }. */
export const norm = (w) => w.toLowerCase().replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "");
const LIMIT = 600; // the longest passage a comment keeps
const tokens = (s) => s.split(/\s+/).map(norm).filter(Boolean);

function runsOf(data, want) {
  const at = data.words.map((w, i) => [norm(w), i]).filter(([w]) => w), out = [];
  if (!want.length) return out;
  for (let i = 0; i + want.length <= at.length; i++) if (want.every((w, j) => at[i + j][0] === w)) out.push([at[i][1], at[i + want.length - 1][1]]);
  return out;
}

/* The [first, last] word of a passage. `spot` is where it was selected, which tells the same
   words apart when a page repeats them. */
export function findRun(data, quote, spot = null) {
  if (!quote || !data?.boxes?.length) return null;
  const want = tokens(quote);
  if (quote.length >= LIMIT - 1 && want.length > 1) want.pop(); // cut off mid-word
  const runs = runsOf(data, want);
  if (!runs.length) return null;
  return spot == null ? runs[0] : runs.reduce((a, b) => (Math.abs(b[0] - spot) < Math.abs(a[0] - spot) ? b : a));
}

/* The words as they are kept with a comment, whole words only. */
export function quoteOf(data, [a, b]) {
  let s = "";
  for (let i = a; i <= b; i++) { const next = s ? `${s} ${data.words[i]}` : data.words[i]; if (next.length > LIMIT) break; s = next; }
  return s;
}

/* One box per line of the passage, so it reads as a marker stroke and not as separate words. */
export function lineBoxes(data, [a, b]) {
  const out = [];
  for (let i = a; i <= b; i++) {
    const [x0, y0, x1, y1] = data.boxes[i], l = out[out.length - 1];
    const same = l && Math.min(l[3], y1) - Math.max(l[1], y0) > (y1 - y0) / 2 && x0 >= l[0] && x0 - l[2] < 40;
    if (same) { l[1] = Math.min(l[1], y0); l[2] = Math.max(l[2], x1); l[3] = Math.max(l[3], y1); } else out.push([x0, y0, x1, y1]);
  }
  return out;
}

/* The word under a point; `reach` is how far outside a word still counts. */
export function wordAt(data, x, y, reach = Infinity) {
  let best = null, far = Infinity;
  (data?.boxes || []).forEach(([x0, y0, x1, y1], i) => {
    const dx = Math.max(x0 - x, 0, x - x1), dy = Math.max(y0 - y, 0, y - y1);
    if (dx > reach || dy > reach) return;
    const d = dx + dy * 4; // the line the pointer is on comes first
    if (d < far) { far = d; best = i; }
  });
  return best;
}

/* The paragraph a word belongs to, or its line when the page's paragraphs don't have it. */
export function paragraphAt(data, i) {
  for (const p of data.paras || []) {
    const hit = runsOf(data, tokens(p.replace(/^## /, "").replace(/[\x01\x02]/g, " "))).find(([a, b]) => a <= i && i <= b); // eslint-disable-line no-control-regex
    if (hit) return hit;
  }
  const line = (k) => { const [, y0, , y1] = data.boxes[i], [, a, , b] = data.boxes[k] || [0, -9, 0, -9]; return Math.min(y1, b) - Math.max(y0, a) > (y1 - y0) / 2; };
  let a = i, b = i;
  while (a > 0 && line(a - 1)) a--;
  while (b < data.boxes.length - 1 && line(b + 1)) b++;
  return [a, b];
}
