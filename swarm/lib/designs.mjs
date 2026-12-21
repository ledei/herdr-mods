// Approved designs: a frozen copy per design in the quest folder (designs.json + designs/<slug>.png).
// Later canvas edits do not change what workers build from.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const file = (dir) => path.join(dir, 'designs.json');
const writeAtomic = (f, text) => { fs.writeFileSync(`${f}.tmp`, text); fs.renameSync(`${f}.tmp`, f); };

export function readDesigns(dir) {
  try {
    const v = JSON.parse(fs.readFileSync(file(dir), 'utf8'));
    return Array.isArray(v) ? v.filter((d) => d && typeof d.slug === 'string') : [];
  } catch {
    return [];
  }
}

const slugOf = (board) => board.replace(/\.dc\.html$/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** The canvas folder: the one holding canvas.json, or its project/ child (a Claude Design export). */
function canvasRoot(canvas) {
  if (typeof canvas !== 'string' || !path.isAbsolute(canvas)) throw new Error('canvas must be an absolute path to a canvas folder');
  for (const c of [canvas, path.join(canvas, 'project')]) if (fs.existsSync(path.join(c, 'canvas.json'))) return c;
  throw new Error(`canvas "${canvas}" has no canvas.json`);
}

function newestShot(root, name) {
  const dir = path.join(root, '.atelier', 'shots');
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return null; }
  const hit = names.filter((n) => n.endsWith(`-${name}.png`)).sort().pop();
  return hit ? path.join(dir, hit) : null;
}

export function addDesign(dir, { canvas, board, title, png, now = new Date().toISOString() }) {
  const root = canvasRoot(canvas);
  const name = String(board ?? '').replace(/\.dc\.html$/, '');
  if (!/^[\w][\w .-]*$/.test(name)) throw new Error(`board "${board}" is not a board name`);
  const boardFile = path.join(root, `${name}.dc.html`);
  if (!fs.existsSync(boardFile)) throw new Error(`Board "${name}" does not exist in ${root}`);
  const sha = crypto.createHash('sha256').update(fs.readFileSync(boardFile)).digest('hex');
  const slug = slugOf(name);
  if (!slug) throw new Error(`board "${board}" is not a board name`);
  let source = null;
  if (png) {
    if (!fs.existsSync(png)) throw new Error(`png "${png}" does not exist`);
    source = png;
  } else {
    source = newestShot(root, name);
  }
  let snapshot = null;
  if (source) {
    fs.mkdirSync(path.join(dir, 'designs'), { recursive: true });
    snapshot = `designs/${slug}.png`;
    fs.copyFileSync(source, path.join(dir, snapshot));
  }
  const entry = { slug, title: title || name, canvas: root, board: `${name}.dc.html`, sha, approvedAt: now, snapshot };
  const all = readDesigns(dir).filter((d) => d.slug !== slug);
  all.push(entry);
  writeAtomic(file(dir), JSON.stringify(all, null, 2) + '\n');
  return entry;
}

export function removeDesign(dir, slug) {
  const all = readDesigns(dir);
  const hit = all.find((d) => d.slug === slug);
  if (!hit) throw new Error(`No approved design "${slug}"`);
  writeAtomic(file(dir), JSON.stringify(all.filter((d) => d !== hit), null, 2) + '\n');
  if (hit.snapshot) fs.rmSync(path.join(dir, hit.snapshot), { force: true });
  return hit;
}

/** Brief lines for workers: each approved design with its frozen snapshot. Empty when there are none. */
export function designsBriefLines(designs, dir) {
  if (!designs?.length) return [];
  return [
    'Approved designs (build from these frozen snapshots, not from the live canvas):',
    ...designs.map((d) => `   - ${d.title} (${d.board}): ${d.snapshot ? path.join(dir, d.snapshot) : 'no snapshot, open the board in the Plan tab'}`),
  ];
}
