// Shared staging bridge between sibling Herdr mods (Browser, Simulator, Atelier, PRs)
// and herdr-chat panes via Herdr's shared("herdr-chat.panes") / shared("herdr-chat.stage").

import { shared, setShared } from "herdr";

export const PANES_KEY = "herdr-chat.panes";
export const STAGE_KEY = "herdr-chat.stage";
const STAGE_TTL_MS = 10 * 60 * 1000;
const MAX_STAGE_ITEMS = 16;
const MAX_SEEN_IDS = 200;

function normalizePanes(raw) {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
}

function normalizeStage(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;
  if (typeof raw === "object") return Array.isArray(raw.items) ? raw.items : [raw];
  return [];
}

/** Publishes or updates this chat pane in shared("herdr-chat.panes") when fields change. */
export function publishChatPane(paneId, { chat = null, terminal = null, provider = null, name = null, sessionFile = null } = {}) {
  if (!paneId) return;
  const cur = normalizePanes(shared(PANES_KEY));
  const next = { pane: paneId, chat, terminal, provider, name, ...(sessionFile ? { sessionFile } : {}) };
  const prev = cur[paneId];
  if (
    prev &&
    prev.pane === next.pane &&
    prev.chat === next.chat &&
    prev.terminal === next.terminal &&
    prev.provider === next.provider &&
    prev.name === next.name &&
    (prev.sessionFile ?? null) === (next.sessionFile ?? null)
  ) {
    return;
  }
  setShared(PANES_KEY, { ...cur, [paneId]: next });
}

/** Removes a closed chat pane from shared("herdr-chat.panes"). */
export function unpublishChatPane(paneId) {
  if (!paneId) return;
  const cur = normalizePanes(shared(PANES_KEY));
  if (!(paneId in cur)) return;
  const next = { ...cur };
  delete next[paneId];
  setShared(PANES_KEY, next);
}

/** Appends a staged payload to shared("herdr-chat.stage"), dropping expired or already-consumed slots. */
export function stageChatItem(item) {
  if (!item || typeof item !== "object") return;
  const now = Date.now();
  const list = normalizeStage(shared(STAGE_KEY)).filter(
    (x) => x && typeof x === "object" && !x.consumed && (!x.at || now - x.at < STAGE_TTL_MS),
  );
  setShared(STAGE_KEY, [...list.slice(-(MAX_STAGE_ITEMS - 1)), item]);
}

/** Strips redundant inline screenshot path tags/lines when the images are attached as chips. */
export function stripAttachedShotNoise(text, images) {
  if (!text) return "";
  const s = String(text);
  if (!images?.length) return s;
  return s
    .replace(/^[ \t]*<screenshot\b[^>]*\/>[ \t]*\r?\n?/gm, "")
    .replace(/^[ \t]*image:[ \t]+.*(?:\r?\n|$)/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trimEnd();
}

function itemTargetsChat(item, myPaneId, chatId) {
  if (!item || typeof item !== "object" || item.consumed) return false;
  return (Boolean(myPaneId) && item.pane === myPaneId) || (Boolean(chatId) && item.chat === chatId);
}

function itemKey(item) {
  if (typeof item.id === "string" && item.id) return item.id;
  return `${item.source ?? ""}:${item.at ?? ""}:${item.pane ?? item.chat ?? ""}:${item.text ?? ""}`;
}

export const ANNOTATION_SOURCES = new Set(["browser", "ios-sim", "atelier", "prs"]);

const SOURCE_SUBTITLES = {
  browser: "Page element",
  "ios-sim": "Simulator annotation",
  atelier: "Atelier canvas",
  prs: "Pull request",
};

const SOURCE_TITLES = {
  browser: "Picked element",
  "ios-sim": "Simulator note",
  atelier: "Canvas item",
  prs: "PR feedback",
};

const oneLine = (s, max = 52) => {
  const clean = String(s ?? "").replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
};

/** Derives concise card title and subtitle for an annotation payload staged from sibling mods. */
export function deriveAttachmentMeta(item, text = "") {
  const source = item?.source ?? "";
  const subtitle = oneLine(item?.subtitle, 40) || SOURCE_SUBTITLES[source] || "Attachment";
  const explicit = oneLine(item?.title);
  if (explicit) return { title: explicit, subtitle };

  const body = String(text ?? "");
  const innerText = /<text>([^<]+)<\/text>/i.exec(body)?.[1];
  const launchTag = /<launch-selected-element\b[^>]*tag="([^"]+)"/i.exec(body)?.[1];
  const tagText = /<element\b[^>]*text="([^"]+)"/i.exec(body)?.[1] ?? innerText;
  const tagName = /<element\b[^>]*tag="([^"]+)"/i.exec(body)?.[1] ?? launchTag;
  const sel = /<element\b[^>]*selector="([^"]+)"/i.exec(body)?.[1];
  if (tagText || sel || tagName) {
    const parts = [tagText, tagName ? `<${tagName}>` : sel].filter(Boolean);
    return { title: oneLine(parts.join(" - ")), subtitle };
  }

  for (const rawLine of body.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || /^<\/?[a-z_:-]+[^>]*>$/i.test(trimmed)) continue;
    return { title: oneLine(trimmed), subtitle };
  }
  return { title: SOURCE_TITLES[source] || "Attachment", subtitle };
}

function applyStagedItem(chatView, item, cx) {
  const images = (Array.isArray(item.images) ? item.images : []).filter((p) => typeof p === "string" && p.trim());
  const text = stripAttachedShotNoise(item.text ?? "", images);
  const keepUnfocused = item.focus === false;
  if ((ANNOTATION_SOURCES.has(item.source) || item.attachment === true) && typeof chatView.composer?.addAttachment === "function") {
    const linkedChips = [];
    for (const imgPath of images) {
      const chip = chatView.composer.addChip(imgPath, { pending: true });
      linkedChips.push(chip);
      chatView.attachImage(chip, cx);
    }
    const { title, subtitle } = deriveAttachmentMeta(item, text);
    chatView.composer.addAttachment({
      id: item.id ?? null,
      title,
      subtitle,
      text,
      source: item.source ?? null,
      chips: linkedChips,
    });
    if (!keepUnfocused) chatView.composer.focus();
    return;
  }
  const origFocus = chatView.composer?.focus;
  if (keepUnfocused && typeof origFocus === "function") {
    chatView.composer.focus = () => {};
  }
  try {
    if (text || !keepUnfocused) chatView.toComposer(text, []);
  } finally {
    if (keepUnfocused && typeof origFocus === "function") {
      chatView.composer.focus = origFocus;
    }
  }
  for (const imgPath of images) {
    const chip = chatView.composer.addChip(imgPath, { pending: true });
    chatView.attachImage(chip, cx);
  }
}

/**
 * Consumes pending items from shared("herdr-chat.stage") targeting this chatView,
 * deduplicated by item.id across re-renders, and clears consumed items cleanly.
 */
export function consumeStagedItems(chatView, cx) {
  if (!chatView?.composer || chatView.viewer || chatView.termbar) return 0;
  const list = normalizeStage(shared(STAGE_KEY));
  if (!list.length) return 0;

  const myPaneId = chatView.myPane?.()?.pane ?? chatView.place?.pane ?? null;
  const chatId = chatView.chat ?? null;
  const seen = (chatView._consumedStageIds ??= new Set());

  let applied = 0;
  const remaining = [];
  for (const item of list) {
    if (!itemTargetsChat(item, myPaneId, chatId)) {
      if (item && typeof item === "object" && !item.consumed) remaining.push(item);
      continue;
    }
    const id = itemKey(item);
    if (!seen.has(id)) {
      seen.add(id);
      if (seen.size > MAX_SEEN_IDS) seen.delete(seen.values().next().value);
      applyStagedItem(chatView, item, cx);
      applied++;
    }
  }

  if (remaining.length !== list.length) {
    setShared(STAGE_KEY, remaining.length ? remaining : null);
  }
  if (applied > 0) {
    chatView.debug?.mark?.();
    cx?.notify?.();
  }
  return applied;
}
