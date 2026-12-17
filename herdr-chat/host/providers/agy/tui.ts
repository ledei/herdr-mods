// An Antigravity TUI's conversation: the SQLite file it has open,
// <home>/.gemini/antigravity-cli/conversations/<id>.db (or one of SQLite's
// files beside it: -wal, -shm, -journal). agy writes the file at its first
// turn, so a TUI with no message yet has none.
//
// No fallback to "the newest conversation", as Codex has: the folder a
// conversation belongs to is inside agy's own database, so a guess could take
// another TUI's conversation over, and agy has no "active writer" error to
// catch that. Where open files can't be read (Windows), the menu doesn't offer it.
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { openFiles, processTree } from "../../process.ts";
import { agySessionPath } from "./profile.ts";
import type { TuiQuery, TuiSession } from "../tui.ts";

const ID_RE = /^[A-Za-z0-9_.-]+$/;
const isValidId = (id: string | undefined | null): id is string =>
  Boolean(id && ID_RE.test(id) && !id.includes(".."));

/** The conversation id of an open file, when it is one of agy's conversations (its .db or a SQLite file beside it). */
function conversationOf(file: string, folder: string): string | null {
  const id = /^(.+)\.db(?:-wal|-shm|-journal)?$/.exec(basename(file))?.[1];
  return id && dirname(file) === folder ? id : null;
}

/** agy's conversations folder (adapter.ts), as lsof names it: through any symlink in the home's path. */
function conversationsFolder(): string {
  const dir = dirname(agySessionPath("x"));
  try {
    return realpathSync(dir);
  } catch {
    return dir;
  }
}

function brainFolder(convDir: string): string {
  const dir = join(dirname(convDir), "brain");
  try {
    return realpathSync(dir);
  } catch {
    return dir;
  }
}

function brainIdOf(file: string, bFolder: string): string | null {
  if (!file.startsWith(bFolder + sep)) return null;
  const rest = file.slice(bFolder.length + 1);
  const id = rest.split(sep)[0];
  return isValidId(id) && existsSync(agySessionPath(id)) ? id : null;
}

function argvConversationId(argv: string[] | undefined): string | null {
  if (!Array.isArray(argv)) return null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith("--conversation=")) {
      const id = a.slice("--conversation=".length).trim();
      if (isValidId(id) && existsSync(agySessionPath(id))) return id;
    } else if (a === "--conversation" && i + 1 < argv.length) {
      const id = argv[i + 1]!.trim();
      if (isValidId(id) && existsSync(agySessionPath(id))) return id;
    }
  }
  return null;
}

export function agyTuiSession(q: TuiQuery): TuiSession {
  const argvId = argvConversationId(q.argv);
  if (argvId) return { session: agySessionPath(argvId) };
  if (isValidId(q.label) && existsSync(agySessionPath(q.label))) {
    return { session: agySessionPath(q.label) };
  }
  const files = openFiles(processTree(q.pid));
  if (!files) throw new Error("this computer can't tell which conversation Antigravity has open: use /resume in a new Antigravity chat");
  const folder = conversationsFolder();
  const ids = new Set(files.map((f) => conversationOf(f, folder)).filter((id): id is string => id !== null));
  if (ids.size === 0) {
    const bFolder = brainFolder(folder);
    for (const f of files) {
      const id = brainIdOf(f, bFolder);
      if (id) ids.add(id);
    }
  }
  if (ids.size > 1) throw new Error(`this Antigravity has ${ids.size} conversations open (${[...ids].join(", ")}): use /resume in a new Antigravity chat`);
  const [id] = ids;
  if (!id) throw new Error("this Antigravity has no conversation open: send it a message first");
  return { session: agySessionPath(id) };
}
