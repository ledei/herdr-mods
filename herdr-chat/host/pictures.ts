// The pictures in replies: a path the agent wrote → a checked copy the app can draw, kept so the reply
// still shows it in a reopened chat when the original has changed or is gone.
//
// Reply text is untrusted: a path is only ever read as a local file, and shown only when its content is
// a whole PNG, JPEG, GIF or WebP of a sane size.
//
// Copies: <stateDir>/pictures/<path>/<reply>-<time>-<content>-<w>x<h>.<ext>, the first three parts hashes and the
// reply's time. The name holds all there is to know, so chats' hosts share the folder without an index to fight over.
import { createHash, randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, linkSync, mkdirSync, openSync, readdirSync, readSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sniff } from "./clipboard.ts";
import { imageSize, type ImageFile } from "./imagesize.ts";

export const PICTURE_LIMITS = {
  bytes: 20 * 1024 * 1024,
  /** Pixels of all its frames together: the app unpacks them to 4 bytes each. */
  pixels: 120_000_000,
  edge: 16_384,
};
const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };
const COPY = /^([0-9a-f]{16})-(\d+)-([0-9a-f]{16})-(\d+)x(\d+)\.(?:png|jpg|gif|webp)$/;

export type Picture = ImageFile | { error: string };

const hash = (b: string | Buffer) => createHash("sha256").update(b).digest("hex").slice(0, 16);

/** The local files `src` may mean, the likeliest first. Throws with the reason when it is no local path. */
function candidates(src: string, cwd: string): string[] {
  if (/^file:/i.test(src)) {
    const m = /^file:(?:\/\/([^/]*))?(\/.*)$/i.exec(src);
    if (!m || (m[1] && m[1].toLowerCase() !== "localhost")) throw new Error("not on this computer");
    try {
      return [fileURLToPath(`file://${m[2]}`)];
    } catch {
      return [m[2]!];
    }
  }
  if (/^data:/i.test(src)) throw new Error("pictures written into the text aren't shown");
  if (/^[a-z][a-z\d+.-]+:/i.test(src)) throw new Error("not a file on this computer");
  let raw = [src];
  try {
    raw = [...new Set([src, decodeURIComponent(src)])]; // %20 for a space
  } catch {}
  if (raw.some((p) => /^[\\/]{2}/.test(p))) throw new Error("not on this computer"); // resolve() would hide it
  return raw.map((p) => (/^~(?=$|[\\/])/.test(p) ? join(homedir(), p.slice(1)) : resolve(cwd, p)));
}

/** A path another computer answers for: opening it would call that computer. */
const remote = (path: string) => /^[\\/]{2}/.test(path) || /^(?:\/system\/volumes\/data)?\/(?:net|network)(?:\/|$)/i.test(normalize(path));

function read(path: string): Buffer {
  // Non-blocking: opening a named pipe would otherwise wait for its writer.
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOCTTY ?? 0));
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error("not a file");
    if (st.size > PICTURE_LIMITS.bytes) throw new Error(`larger than ${PICTURE_LIMITS.bytes / 1024 / 1024} MB`);
    const b = Buffer.alloc(st.size);
    let n = 0;
    for (let k = 1; n < b.length && k > 0; n += k) k = readSync(fd, b, n, b.length - n, n);
    return b.subarray(0, n);
  } finally {
    closeSync(fd);
  }
}

/** Whether the file has its end: one still being written, or cut short, draws as a broken picture. */
function whole(b: Buffer, mime: string): boolean {
  if (mime === "image/png") return b.lastIndexOf("IEND") > 0;
  if (mime === "image/jpeg") return b.lastIndexOf(Buffer.from([0xff, 0xd9])) > 0;
  if (mime === "image/gif") return b.lastIndexOf(0x3b) > 12;
  return b.length >= b.readUInt32LE(4) + 8;
}

/** A GIF's images, by its blocks: one may come without the extension that marks an animation's frames. */
function gifFrames(b: Buffer): number {
  const table = (flags: number) => (flags & 0x80 ? 3 << ((flags & 7) + 1) : 0);
  let n = 0;
  let i = 13 + table(b[10]!);
  while (i < b.length && b[i] !== 0x3b) {
    if (b[i] === 0x2c) {
      n++;
      i += 11 + table(b[i + 9] ?? 0); // the descriptor, its colours, the code size
    } else if (b[i] === 0x21) i += 2;
    else throw new Error("damaged or unfinished file");
    while (i < b.length && b[i] !== 0) i += b[i]! + 1; // its data
    i++;
  }
  if (i >= b.length || !n) throw new Error("damaged or unfinished file");
  return n;
}

function frames(b: Buffer, mime: string): number {
  if (mime === "image/gif") return gifFrames(b);
  const mark = mime === "image/webp" ? Buffer.from("ANMF") : mime === "image/png" ? Buffer.from("fcTL") : null;
  let n = 0;
  if (mark) for (let i = b.indexOf(mark); i >= 0; i = b.indexOf(mark, i + 4)) n++;
  return Math.max(1, n);
}

/** Reads and checks a picture. Throws with the reason, in words for the person. */
function check(path: string): { bytes: Buffer; mime: string; w: number; h: number } {
  let bytes: Buffer;
  try {
    bytes = read(path);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (!code) throw e;
    throw new Error(code === "ENOENT" || code === "ENOTDIR" ? "file not found" : code === "EACCES" || code === "EPERM" ? "no permission to read it" : "can't be read");
  }
  const mime = sniff(bytes);
  if (!mime) throw new Error("not a PNG, JPEG, WebP or GIF picture");
  const size = imageSize(bytes);
  if (!size || !whole(bytes, mime)) throw new Error("damaged or unfinished file");
  if (Math.max(size.w, size.h) > PICTURE_LIMITS.edge || size.w * size.h * frames(bytes, mime) > PICTURE_LIMITS.pixels) throw new Error("too many pixels to show");
  return { bytes, mime, ...size };
}

type Copy = { path: string; reply: string; at: number; content: string; size: { w: number; h: number } };

export class Pictures {
  private dir: string;
  private cwd: string;
  private log: (msg: string) => void;

  /** @param dir <stateDir>/pictures @param cwd the chat's folder, for relative paths */
  constructor(dir: string, cwd: string, log: (msg: string) => void) {
    this.dir = dir;
    this.cwd = cwd;
    this.log = log;
  }

  /**
   * The picture `src` names in a reply. `before`: the reply's text up to its end, which with the reply's time `ts`
   * tells this showing of a file from others. `past`: the reply comes from the session's history, so what it showed
   * then goes before what the file holds now.
   */
  get(src: string, before: string, ts: number, past: boolean): Picture {
    let paths: string[];
    try {
      paths = candidates(src, this.cwd);
      if (paths.some(remote)) throw new Error("not on this computer");
    } catch (e) {
      return { error: (e as Error).message };
    }
    const reply = hash(before.trimStart());
    if (past) {
      const kept = paths.flatMap((p) => this.copies(p)).filter((c) => c.reply === reply);
      const own = kept.sort((a, b) => Math.abs(a.at - ts) - Math.abs(b.at - ts))[0];
      if (own) return { path: own.path, size: own.size };
    }
    let error = "";
    for (const p of paths) {
      try {
        return this.keep(p, reply, ts);
      } catch (e) {
        // The first path is the one written; a decoded one that exists says more than its "not found".
        if (!error || error === "file not found") error = (e as Error).message;
      }
    }
    return { error };
  }

  private folder(path: string): string {
    return join(this.dir, hash(path));
  }

  private copies(path: string): Copy[] {
    const dir = this.folder(path);
    let names: string[] = [];
    try {
      names = readdirSync(dir);
    } catch {}
    return names.flatMap((n) => {
      const m = COPY.exec(n);
      return m ? [{ path: join(dir, n), reply: m[1]!, at: Number(m[2]), content: m[3]!, size: { w: Number(m[4]), h: Number(m[5]) } }] : [];
    });
  }

  private keep(path: string, reply: string, ts: number): ImageFile {
    const { bytes, mime, w, h } = check(path);
    const dir = this.folder(path);
    const content = hash(bytes);
    const to = join(dir, `${reply}-${Math.round(ts)}-${content}-${w}x${h}.${EXT[mime]}`);
    const file = { path: to, size: { w, h } };
    const have = this.copies(path);
    if (have.some((c) => c.path === to)) return file;
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const twin = have.find((c) => c.content === content);
      if (twin) {
        try {
          linkSync(twin.path, to); // the same picture shown again takes no more room
          return file;
        } catch {}
      }
      const tmp = join(dir, `.${randomBytes(6).toString("hex")}`);
      try {
        writeFileSync(tmp, bytes, { mode: 0o600 });
        renameSync(tmp, to);
      } catch (e) {
        rmSync(tmp, { force: true });
        throw e;
      }
      return file;
    } catch (e) {
      this.log(`picture copy failed: ${(e as Error).message}`);
      throw new Error("could not be saved for the chat");
    }
  }
}
