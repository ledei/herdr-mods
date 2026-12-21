// `herdr-chat pin`: the agent's side of the chat's Pinned card (pins.ts), through
// the chat's own host (the pin_* ops), so the host stays the one writer. Inside
// a chat the host's environment names the chat (HERDR_CHAT_ID, HERDR_CHAT_STATE_DIR).
// The host takes every connection but the mod's as the agent: no flag here makes it the person.
import { readFileSync } from "node:fs";
import type { Args } from "./args.ts";
import type { PinView } from "./pins.ts";

export const PIN_USAGE = `herdr-chat pin                      the poster and the pinned messages (with their ids)
herdr-chat pin write --rev <n>      the whole poster from stdin, or --text '<markdown>'; --rev: the rev you read (needed)
herdr-chat pin append <line>        one line at the end of the poster
herdr-chat pin message --last       pin your last answer; or --text '<words from a message>'
herdr-chat pin unpin <id>           unpin a message
herdr-chat pin json                 all of it as JSON
The poster is short Markdown the person also edits (headings, lists, checkboxes). Your edits wait while they type,
then merge line by line. Their edits never wake you: you get the poster with your next prompt.`;

type Req = (op: string, args: Record<string, unknown>) => Promise<unknown>;

export function render(v: PinView): string {
  const out = [`Poster (rev ${v.rev}${v.waiting ? `, ${v.waiting} edit(s) of yours waiting while the person types` : ""}):`, v.poster.trim() ? v.poster : "(empty)"];
  if (v.pins.length) out.push("", "Pinned messages:", ...v.pins.map((p) => `[${p.id}] ${p.author}, pinned by ${p.by === "agent" ? "you" : "the person"}: ${p.text.replace(/\s+/g, " ").slice(0, 300)}`));
  return out.join("\n");
}

/** Runs one `pin` verb; returns what to print. */
export async function pinCli(a: Args, req: Req, stdin: () => string = () => readFileSync(0, "utf8")): Promise<string> {
  const [verb = "read", ...rest] = a.rest;
  const flag = (k: string) => a.flags.get(k)?.[0];
  switch (verb) {
    case "read":
      return render((await req("pins", {})) as PinView);
    case "json":
      return JSON.stringify(await req("pins", {}), null, 2);
    case "write": {
      // The rev it read: what the person wrote since then merges in, never lost.
      const rev = Number(flag("rev"));
      if (flag("rev") === undefined || !Number.isInteger(rev)) throw new Error("write needs --rev <n>: the rev of the poster you read (herdr-chat pin shows it)");
      const text = flag("text") ?? stdin();
      const r = (await req("pin_poster", { text, rev })) as PinView & { queued: boolean };
      return r.queued ? "Saved: it waits while the person types, then merges." : `Saved (rev ${r.rev}).`;
    }
    case "append": {
      const line = rest.join(" ") || flag("text");
      if (!line) throw new Error("append needs a line");
      const r = (await req("pin_poster", { append: line })) as PinView & { queued: boolean };
      return r.queued ? "Added: it waits while the person types, then merges." : `Added (rev ${r.rev}).`;
    }
    case "message": {
      const text = flag("text") ?? (rest.join(" ") || undefined);
      if (!text && !a.flags.has("last")) throw new Error("message needs --last or --text '<words from the message>'");
      const v = (await req("pin_message", text ? { text } : { last: true })) as PinView;
      return `Pinned [${v.pins[0]?.id}].`;
    }
    case "unpin": {
      const id = rest[0] ?? flag("id");
      if (!id) throw new Error("unpin needs a pin id (herdr-chat pin lists them)");
      await req("pin_remove", { pin: id });
      return "Unpinned.";
    }
    case "help":
      return PIN_USAGE;
  }
  throw new Error(`unknown pin verb ${verb}\n${PIN_USAGE}`);
}
