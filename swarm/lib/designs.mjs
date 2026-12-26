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

const oneLine = (text) => String(text ?? '').replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim().slice(0, 120);
/** The saved designs and their pictures as one hash: what the person can look at while the plan waits for them. */
export function designsSha(dir) {
  const hash = crypto.createHash('sha256').update(JSON.stringify(readDesigns(dir)));
  for (const { snapshot } of readDesigns(dir)) if (typeof snapshot === 'string') try { hash.update(fs.readFileSync(path.join(dir, snapshot))); } catch { hash.update('gone'); }
  return hash.digest('hex');
}

const slugOf = (board) => board.replace(/\.dc\.html$/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** The canvas folder: the one holding canvas.json, or its project/ child (a Claude Design export). */
export function canvasRoot(canvas) {
  if (typeof canvas !== 'string' || !path.isAbsolute(canvas)) throw new Error('canvas must be an absolute path to a canvas folder');
  for (const c of [canvas, path.join(canvas, 'project')]) if (fs.existsSync(path.join(c, 'canvas.json'))) return c;
  throw new Error(`canvas "${canvas}" has no canvas.json`);
}

function newestShot(root, name) {
  const dir = path.join(root, '.atelier', 'shots');
  let names = [];
  try {
    if (!fs.realpathSync(dir).startsWith(fs.realpathSync(root) + path.sep)) return null; // .atelier or shots linked elsewhere
    names = fs.readdirSync(dir);
  } catch { return null; }
  const hit = names.filter((n) => n.endsWith(`-${name}.png`)).sort().pop();
  return hit ? path.join(dir, hit) : null;
}

const shaOf = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

/** The board as it is now, with its picture: { root, name, base, sha, source, old }. `source` is the bytes of `png`, else of the newest shot, or null; `old` says that the board was changed after it. */
function boardNow({ canvas, board, png }) {
  const root = canvasRoot(canvas);
  const name = String(board ?? '').replace(/\.dc\.html$/, '');
  if (!/^[\w][\w .-]*$/.test(name)) throw new Error(`board "${board}" is not a board name`);
  const boardFile = path.join(root, `${name}.dc.html`);
  if (!fs.existsSync(boardFile)) throw new Error(`Board "${name}" does not exist in ${root}`);
  const sha = shaOf(fs.readFileSync(boardFile));
  const base = slugOf(name);
  if (!base) throw new Error(`board "${board}" is not a board name`);
  let source = null;
  let shot = png;
  if (png) {
    if (!fs.existsSync(png)) throw new Error(`png "${png}" does not exist`);
    source = readPng(png, { follow: true });
    if (!source) throw new Error(`png "${png}" is not a PNG image (a .png file that starts with the PNG signature)`);
  } else {
    shot = newestShot(root, name);
    source = shot && readPng(shot, { follow: false }); // the canvas is agent-writable: a link or a non-PNG shot is skipped
  }
  const changed = (f) => fs.statSync(f).mtimeMs;
  return { root, name, base, sha, source, old: Boolean(source) && changed(shot) < changed(boardFile) };
}

/** Writes a picture into the quest's designs folder and returns its path from the quest folder. */
function savePicture(dir, name, source) {
  const designs = designsDir(dir, { create: true });
  if (!designs) throw new Error(`${path.join(dir, 'designs')} is not a plain folder (a link?): remove it and add the design again`);
  const dest = path.join(designs, name);
  fs.rmSync(dest, { force: true }); // a link planted at the destination is removed, never written through
  fs.writeFileSync(dest, source, { flag: 'wx' });
  return `designs/${name}`;
}

/** A board the person is asked about: { title, canvas, board, sha, picture, pictureSha }, with a picture of its own that nothing later changes. Saves no design. */
export function freezeDesign(dir, { canvas, board, title, png }) {
  const { root, name, base, sha, source, old } = boardNow({ canvas, board, png });
  if (old) throw new Error(`Not asked: the picture of "${name}" is older than the board, so the person would see something else than what they approve. Take a new picture of the board, then ask again.`);
  const pictureSha = source && shaOf(source);
  return {
    title: oneLine(title) || name, canvas: root, board: `${name}.dc.html`, sha,
    picture: source && path.join(dir, savePicture(dir, `asked-${base}-${shaOf(`${sha} ${pictureSha}`).slice(0, 12)}.png`, source)), pictureSha,
  };
}

/** What `add` saves for a yes to this question: the frozen picture, null without one. Throws when it is not what they saw. */
function picturedThen({ picture, pictureSha }) {
  if (!picture) return null;
  const source = readPng(picture, { follow: false });
  if (!source || shaOf(source) !== pictureSha) throw new Error(CHANGED);
  return source;
}
const CHANGED = 'The design has changed, ask again: herdr-swarm design <swarm_id> ask.';

/**
 * `late` marks one that came after the approval. `keep` gets the saved one this would replace, and throws when it has to stay.
 * `asked` is what the person said yes to in their post `personPost`, from freezeDesign: exactly that is saved, or nothing.
 */
export function addDesign(dir, { canvas, board, title, png, late = false, keep = () => {}, asked = null, personPost, now = new Date().toISOString() }) {
  const is = boardNow({ canvas, board, png });
  const { root, name, base, sha } = is;
  if (asked && asked.sha !== sha) throw new Error(CHANGED);
  const source = asked ? picturedThen(asked) : is.source;
  const before = readDesigns(dir);
  const same = (d) => d.board === `${name}.dc.html` && d.canvas === root; // adding the same board again replaces it
  const mine = before.find(same);
  keep(mine);
  // "My Board" and "my-board" slug alike: another board never takes over an existing slug (-2, -3, ...).
  const taken = new Set(before.filter((d) => !same(d)).map((d) => d.slug));
  let slug = mine?.slug ?? base;
  for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
  const snapshot = source ? savePicture(dir, `${slug}.png`, source) : null;
  const entry = { slug, title: asked?.title || oneLine(title) || name, canvas: root, board: `${name}.dc.html`, sha, approvedAt: now, snapshot, ...(late ? { late } : {}), ...(asked ? { personPost } : {}) };
  const all = before.filter((d) => !same(d));
  all.push(entry);
  if (mine?.snapshot && mine.snapshot !== snapshot) removeSnapshot(dir, mine.snapshot); // a re-add without a png must not orphan the old one
  writeAtomic(file(dir), JSON.stringify(all, null, 2) + '\n');
  return entry;
}

const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');
/** The bytes of a regular .png file that starts with the PNG signature, else null. Read through one descriptor, so the
 *  file checked is the file copied; follow: false refuses a link (O_NOFOLLOW). */
function readPng(file, { follow }) {
  if (!/\.png$/i.test(file)) return null;
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (follow ? 0 : fs.constants.O_NOFOLLOW));
    if (!fs.fstatSync(fd).isFile()) return null;
    const bytes = fs.readFileSync(fd);
    return bytes.subarray(0, 8).equals(PNG_SIGNATURE) ? bytes : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** <dir>/designs as a real folder (not a link), by its real path; null when it is missing or a link. */
function designsDir(dir, { create = false } = {}) {
  const want = path.join(fs.realpathSync(dir), 'designs');
  if (create) fs.mkdirSync(want, { recursive: true });
  try { return fs.lstatSync(want).isDirectory() ? want : null; } catch { return null; }
}

/** Deletes designs/<name>.png only when it is a plain file directly in the real <dir>/designs folder: designs.json is
 *  plain text anyone can edit, and a link planted in designs/ (or designs/ itself a link) must not reach another file. */
function removeSnapshot(dir, snapshot) {
  const designs = designsDir(dir);
  const name = String(snapshot).replace(/^designs\//, '');
  if (!designs || !/^[\w.-]+\.png$/i.test(name) || name.startsWith('.')) return;
  const target = path.join(designs, name);
  try { if (fs.lstatSync(target).isFile()) fs.rmSync(target); } catch { /* gone already */ }
}

export function removeDesign(dir, slug) {
  const all = readDesigns(dir);
  const hit = all.find((d) => d.slug === slug);
  if (!hit) throw new Error(`No approved design "${slug}"`);
  writeAtomic(file(dir), JSON.stringify(all.filter((d) => d !== hit), null, 2) + '\n');
  if (typeof hit.snapshot === 'string') removeSnapshot(dir, hit.snapshot);
  return hit;
}

/** Brief lines for workers: each approved design with its frozen snapshot, then those added after the approval. Empty when there are none. */
export function designsBriefLines(designs, dir) {
  const lines = (title, list) => (list.length ? [title, ...list.map((d) => `   - ${oneLine(d.title)} (${oneLine(d.board)}): ${d.snapshot && fs.existsSync(path.join(dir, d.snapshot)) ? path.join(dir, d.snapshot) : 'no snapshot, open the board in the Plan tab'}`)] : []);
  return [
    ...lines('Approved designs (build from these frozen snapshots, not from the live canvas):', (designs ?? []).filter((d) => !d.late)),
    ...lines('Not approved by the person, added after they approved the plan (an approved design wins where they differ):', (designs ?? []).filter((d) => d.late)),
  ];
}
