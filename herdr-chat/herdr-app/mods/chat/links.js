// A link clicked in markdown the chat draws (an answer, a dialog, a question): what it points at.
// Links come from agent output, so only two kinds open: a web page (http/https, the app's own
// opener) and a local file (the editor, as a tool card's path: main.js openFile). Every other
// scheme, and a network path (Windows would sign in to that server), is refused.

// → { kind: "web", url } | { kind: "file", path, line } | { kind: "refused", url }
export const BROWSER_OPEN_KEY = "herdr-browser.open";

/**
 * Finds a Browser mod node in the Herdr layout tree, if present.
 * @param {any} node
 * @param {string | null} [stackId]
 * @param {string | null} [panelId]
 * @returns {{ child: string, stack: string, panel: string } | null}
 */
export function findBrowserPanel(node, stackId = null, panelId = null) {
  if (!node || typeof node !== "object") return null;
  if (node.id === "browser" || node.mod === "browser") {
    return { child: node.id || "browser", stack: stackId || "panel-body", panel: panelId || "panel" };
  }
  const kids = Array.isArray(node.children) ? node.children : null;
  if (!kids) return null;
  const nextPanel = node.id === "panel" ? "panel" : panelId;
  const hasDirectBrowser = kids.some((/** @type {any} */ c) => c && (c.id === "browser" || c.mod === "browser"));
  const nextStack = node.id === "panel-body" ? "panel-body" : (hasDirectBrowser && node.id ? node.id : stackId);
  for (const child of kids) {
    const found = findBrowserPanel(child, nextStack, nextPanel);
    if (found) return found;
  }
  return null;
}

/**
 * Opens an http(s) URL in the Browser mod if installed in the layout, else the OS browser.
 * @param {string} url
 * @param {{ open_url?: (u: string) => void } | null | undefined} cx
 * @param {{ layout?: () => any, setShared?: (k: string, v: any) => void, run?: (cmd: string, args: any) => void }} [herdr]
 * @returns {"browser" | "external"}
 */
export function openWebUrl(url, cx, { layout, setShared, run } = {}) {
  const hit = typeof layout === "function" ? findBrowserPanel(layout()) : null;
  if (hit && typeof setShared === "function" && typeof run === "function") {
    setShared(BROWSER_OPEN_KEY, { url, at: Date.now() });
    run("layout.select", { stack: hit.stack, child: hit.child });
    run("layout.show", { id: hit.panel });
    return "browser";
  }
  cx?.open_url?.(url);
  return "external";
}

export function linkTarget(url) {
  const raw = String(url ?? "").trim();
  const refused = { kind: "refused", url: raw };
  if (/^https?:\/\/[^/]/i.test(raw)) return { kind: "web", url: raw };
  // The fragment: a line when it's #L12 or #L12-L20 (GitHub style); any other (#install) is dropped.
  const hash = raw.indexOf("#");
  const frag = hash < 0 ? "" : raw.slice(hash + 1);
  let path = hash < 0 ? raw : raw.slice(0, hash);
  let line = /^L(\d+)(?:-L?\d+)?$/i.test(frag) ? Number(/\d+/.exec(frag)[0]) : null;
  if (/^file:/i.test(path)) {
    // file:///p and file://localhost/p are local; file://server/p is a network path.
    const m = /^file:(?:\/\/(?:localhost)?)?(\/.*)$/i.exec(path);
    if (!m) return refused;
    path = decode(m[1]);
    if (/^\/[A-Za-z]:[\\/]/.test(path)) path = path.slice(1); // /C:/… → C:/…
  } else if (/^[a-z][a-z0-9+.-]*:(?!\d+(?::\d+)?$)/i.test(path) && !/^[A-Za-z]:[\\/]/.test(path)) {
    // Another scheme (mailto:, javascript:, vscode:…). Not a scheme: C:\ (a drive), main.js:42 (a line).
    return refused;
  }
  if (!path || /^[\\/]{2}/.test(path)) return refused;
  // A line, compiler style: :12 or :12:3.
  const at = /:(\d+)(?::\d+)?$/.exec(path);
  if (at) {
    line ??= Number(at[1]);
    path = path.slice(0, at.index);
  }
  return path ? { kind: "file", path, line } : refused;
}

function decode(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
