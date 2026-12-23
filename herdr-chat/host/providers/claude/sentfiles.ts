// SendUserFile: files Claude hands to the person. The chat shows them as a reply that names them, a picture
// drawn (pictures.ts checks and keeps it) and any other file as a link. Live and from the transcript the same.
import type { NormalizedEvent } from "../types.ts";

type Rec = Record<string, any>;

const label = (s: string) => s.replace(/[\\[\]]/g, "\\$&");

/** `tur`: the tool's structured result, {caption, attachments: [{path, isImage}]}. Null when it sent nothing the chat can name. */
export function sentFiles(name: string, tur: unknown): Extract<NormalizedEvent, { type: "assistant_end" }> | null {
  if (name !== "SendUserFile" || !tur || typeof tur !== "object") return null;
  const { caption, attachments } = tur as Rec;
  if (!Array.isArray(attachments)) return null;
  const files = attachments
    .filter((f: Rec) => typeof f?.path === "string" && f.path && !/[\p{Cc}<>]/u.test(f.path)) // what `(<path>)` can't hold
    .map((f: Rec) => `${f.isImage === true ? "!" : ""}[${label(f.path.split(/[\\/]/).at(-1) || f.path)}](<${f.path.replace(/\\/g, "\\\\")}>)`);
  if (!files.length) return null;
  const said = typeof caption === "string" ? caption.trim() : "";
  return { type: "assistant_end", content: [{ type: "text", text: [...(said ? [said] : []), ...files].join("\n\n") }] };
}
