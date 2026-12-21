// Secret redaction for local dev logs. SOURCE OF TRUTH: <repo>/devlog/redact.js (devlog/sync.mjs copies it next to
// every devlog.js, and to swarm/lib/redact.mjs for the quest log). Pure: no imports, no Node or host APIs, so the
// QuickJS mod runtime and Node load the same file. Mirrors SECRET_PATTERNS in herdr-chat/host/checkpoint.ts and adds more.
const R = "[REDACTED]";
const NAMES = "password|passwd|passphrase|pwd|token|with-token|secret|api-?key|auth-?token|access-?token|apikey";

export const SECRET_PATTERNS = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, "[REDACTED PRIVATE KEY]"],
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*$/g, "[REDACTED PRIVATE KEY]"], // unterminated block: redact to the end
  [/\bsk-ant-[A-Za-z0-9_-]{10,}/g, R],
  [/\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}/g, R],
  [/\b[sr]k_(?:live|test)_[A-Za-z0-9]{8,}/g, R], // Stripe secret and restricted keys
  [/\brk_[A-Za-z0-9_]{16,}/g, R],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, R],
  [/\b(?:gh[pousr]|github_pat)_[A-Za-z0-9_]{20,}/g, R],
  [/\bnpm_[A-Za-z0-9]{20,}/g, R],
  [/\bglpat-[A-Za-z0-9_-]{16,}/g, R],
  [/\b(?:xox[a-z]|xapp)-[A-Za-z0-9-]{10,}/g, R], // Slack bot, user, app, refresh tokens
  [/https:\/\/hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9\/_-]+/g, "https://hooks.slack.com/[REDACTED]"],
  [/\bAKIA[0-9A-Z]{16}\b/g, R],
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi, "$1" + R],
  [/\b(Authorization["']?\s*[:=]\s*["']?(?:Bearer|Basic|Token|Digest|ApiKey)\s+)(?:[A-Za-z0-9_.-]+=(?:"[^"\r\n]*"|[^\s,\r\n]+)(?:\s*,\s*[A-Za-z0-9_.-]+=(?:"[^"\r\n]*"|[^\s,\r\n]+))*|[^\s"'`\r\n]{4,})/gi, "$1" + R],
  // Any other Authorization value (an unknown scheme or a bare token).
  [/\b(Authorization["']?\s*[:=]\s*["']?)(?!(?:[A-Za-z][\w-]*\s+)?\[REDACTED)(?:[A-Za-z][\w-]*\s+)?[^\s"'`\\,]{6,}/gi, "$1" + R],
  // Cookie and Set-Cookie headers: the whole value, up to the end of the line or the closing quote.
  [/\b((?:Set-)?Cookie["']?\s*:\s*["']?)(?!\[REDACTED)[^\r\n"'\\]+/gi, "$1" + R],
  // The lookbehind starts a scheme only where a scheme can start, so a long word is tried once, not once per letter.
  [/((?<![a-z0-9+.-])[a-z][a-z0-9+.-]*:\/\/)([^:\s/@"'`<>]+):([^@\s/"'`<>]+)@/gi, "$1$2:[REDACTED]@"],
  [/(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "[REDACTED JWT]"], // from a token start only: linear on "eyJ-" runs
  // CLI flags: --password hunter2, --token=abc, and the JSON form of an argv array ["--password","hunter2"].
  [new RegExp(`(--?(?:${NAMES})(?:=|\\s+)["']?)(?!\\[REDACTED)[^\\s"'\`]+`, "gi"), "$1" + R],
  [new RegExp(`(--?(?:${NAMES})"\\s*,\\s*")(?!\\[REDACTED)[^"]+`, "gi"), "$1" + R],
  // NAME_KEY=..., *_TOKEN=..., *_SECRET=..., *_PASSWORD=..., pass=...: an assignment whose name ends in a credential word.
  // Names are matched from the start of a name only ((?<![A-Za-z0-9_-])), so a long run of name characters is scanned
  // once, not once per position (these were quadratic on 64k of "a-").
  [/((?<![A-Za-z0-9_-])(?:[A-Za-z0-9_-]*[_-])?(?:key|token|secret|password|passwd|passphrase|pwd|pass)\s*=\s*["']?)(?!\[REDACTED)[^\s"'`]{3,}/gi, "$1" + R],
  // A name ending in a password word, any prefix, quoted or not, := : PGPASSWORD=hunter2, {"password":"hunter2"}.
  // (?=(...))\2 takes the whole name at once (no backtracking into it); the lookbehind then checks how it ends.
  [/(["']?(?<![A-Za-z0-9_-])(?=([A-Za-z0-9_-]+))\2(?<=password|passwd|passphrase)["']?\s*[:=]\s*["']?)(?!\[REDACTED)[^\s"'`,]{3,}/gi, "$1" + R],
  [/(["']?(?<![A-Za-z0-9_-])(?=([A-Za-z0-9_-]+))\2(?<=api[_-]?key|secret|secret[_-][A-Za-z0-9_-]+|token|password|passwd|auth|auth_token)["']?\s*[:=]\s*["']?)(?!\[REDACTED)[^\s"'`]{8,}/gi, "$1" + R],
];

// Every pattern is linear, but a log line has no use for more than this; the rest is cut before redaction.
const MAX_TEXT_CHARS = 20000;
const cut = (s, max) => (s.length > max ? `${s.slice(0, max)}…[cut ${s.length - max} chars]` : s);

export function redactSecrets(text) {
  let out = cut(String(text ?? ""), MAX_TEXT_CHARS);
  for (const [re, rep] of SECRET_PATTERNS) out = out.replace(re, rep);
  return out;
}

// A log field is cut here, before redaction. A secret that starts inside the first MAX_REDACT_CHARS stays whole for the
// redactor; the tail is only dropped. Object keys are cut and redacted too (JSON.stringify never passes keys to a replacer).
const MAX_REDACT_CHARS = 8000;
const MAX_KEY_CHARS = 200;
const SECRET_FLAG = new RegExp(`^--?(?:${NAMES})$`, "i");

function safeKeys(v) {
  const keys = Object.keys(v);
  const safe = keys.map((k) => redactSecrets(cut(k, MAX_KEY_CHARS)));
  if (safe.every((k, i) => k === keys[i])) return v;
  const out = {};
  keys.forEach((k, i) => { out[safe[i]] = v[k]; });
  return out;
}

/** JSON.stringify replacer: redacts each string and key, and the value after a secret flag in an argv array. Compose with your own via redactReplacer(next). */
export function redactReplacer(next) {
  return function (k, v) {
    if (typeof v === "string") {
      v = Array.isArray(this) && Number(k) > 0 && typeof this[Number(k) - 1] === "string" && SECRET_FLAG.test(this[Number(k) - 1]) ? R : redactSecrets(cut(v, MAX_REDACT_CHARS));
    } else if (v && typeof v === "object" && !Array.isArray(v)) {
      v = safeKeys(v);
    }
    return next ? next.call(this, k, v) : v;
  };
}
