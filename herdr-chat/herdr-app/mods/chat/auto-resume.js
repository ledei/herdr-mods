// Auto-resume planning for rate-limited / quota-exhausted chats, connected with usage-limits.

export const USAGE_STATE_KEY = "usage-limits.state";
export const USAGE_PREFS_KEY = "usage-limits.prefs";
export const USAGE_REFRESH_KEY = "usage-limits.refresh";
export const AUTO_RESUME_PROMPT = "Continue where you left off.";
export const SKEW_CUSHION_MS = 8_000;
export const MAX_AUTO_ATTEMPTS = 2;
const RETRY_COOLDOWN_MS = 30_000;

const PHRASE_RE = /(?:resets?\s+(?:in|after)|try\s+again\s+in|retry(?:\s+(?:after|in))?)\s+([^.;!\n]+)/i;
const PART_RE = /(\d+)\s*(d(?:ays?)?|h(?:rs?|ours?)?|m(?:ins?|inutes?)?|s(?:ecs?|econds?)?)(?=\s*\d|$|[\s,;)!?.])/gi;
const UNIT_MS = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1_000 };

const PROVIDER_USAGE_KEY = { agy: "antigravity", claude: "claude", codex: "codex" };
const THIRD_PARTY_MODEL_RE = /claude|anthropic|gpt|openai|opus|sonnet|haiku|\bo[134]\b|3p/i;

/** Parses relative reset durations like "Resets in 39m1s" into an epoch millisecond timestamp. */
export function parseResetDurationMs(text, now = Date.now()) {
  if (!text) return null;
  const m = PHRASE_RE.exec(String(text));
  if (!m) return null;
  let total = 0;
  let matched = false;
  PART_RE.lastIndex = 0;
  for (let p = PART_RE.exec(m[1]); p !== null; p = PART_RE.exec(m[1])) {
    const val = Number(p[1]);
    const unit = UNIT_MS[p[2][0].toLowerCase()];
    if (Number.isFinite(val) && val >= 0 && unit) {
      total += val * unit;
      matched = true;
    }
  }
  return matched && total > 0 ? now + total : null;
}

/** Formats remaining milliseconds cleanly for banners/buttons ("39m 1s", "2h 4m", "45s", "now"). */
export function formatCountdown(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return "now";
  const totalSec = Math.ceil(ms / 1000);
  const d = Math.floor(totalSec / 86_400);
  const h = Math.floor((totalSec % 86_400) / 3_600);
  const m = Math.floor((totalSec % 3_600) / 60);
  const s = totalSec % 60;
  if (d > 0) return h > 0 ? `${d}d ${h}h` : `${d}d`;
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

/** Matches the active chat's provider/model to its relevant window(s) in usage-limits.state. */
export function matchUsageWindow(providerId, model, usageLimitsState, now = Date.now()) {
  const key = PROVIDER_USAGE_KEY[providerId] ?? providerId;
  const bucket = key && usageLimitsState && typeof usageLimitsState === "object" ? usageLimitsState[key] : null;
  const report = bucket?.report ?? bucket?.lastGood ?? null;
  const observedAtMs = typeof report?.observedAt === "number" ? report.observedAt * 1000 : 0;
  const windows = Array.isArray(report?.windows) ? report.windows : [];
  if (!windows.length) {
    return { hasData: false, observedAtMs, blocked: false, resetsAtMs: null, windowLabel: null };
  }

  let candidates = windows;
  if (key === "antigravity") {
    const modelHint = `${model?.provider ?? ""} ${model?.id ?? ""} ${model?.name ?? ""}`.trim();
    if (modelHint) {
      const wantPrefix = THIRD_PARTY_MODEL_RE.test(modelHint) ? "3p-" : "gemini-";
      const scoped = windows.filter((w) => typeof w?.id === "string" && w.id.startsWith(wantPrefix));
      if (scoped.length) candidates = scoped;
    }
  }

  const activeBlocked = candidates.filter(
    (w) => typeof w?.percent === "number" && w.percent >= 100 && (w.resetsAt == null || w.resetsAt * 1000 > now),
  );
  if (!activeBlocked.length) {
    return { hasData: true, observedAtMs, blocked: false, resetsAtMs: null, windowLabel: null };
  }

  const withReset = activeBlocked.filter((w) => typeof w.resetsAt === "number" && Number.isFinite(w.resetsAt));
  const resetsAtMs = withReset.length ? Math.max(...withReset.map((w) => w.resetsAt * 1000)) : null;
  const primary = withReset.sort((a, b) => b.resetsAt - a.resetsAt)[0] ?? activeBlocked[0];
  return {
    hasData: true,
    observedAtMs,
    blocked: true,
    resetsAtMs,
    windowLabel: primary?.long ?? primary?.short ?? null,
  };
}

/** Computes whether this chat is armed to auto-resume, its countdown target, and whether to fire now. */
export function planAutoResume({
  rateLimit,
  providerId,
  model = null,
  usageLimitsState = null,
  globalEnabled = false,
  override = null,
  episode = null,
  now = Date.now(),
}) {
  if (!rateLimit || !episode) {
    return { armed: false, resumeAtMs: null, remainingMs: null, ready: false, needsRefresh: false, clearedByUsageLimits: false, capped: false, windowLabel: null };
  }
  const armed = override !== null && override !== undefined ? Boolean(override) : Boolean(globalEnabled);
  const attempts = episode.attempts ?? 0;
  const capped = attempts >= MAX_AUTO_ATTEMPTS;

  const msgResetAt =
    typeof rateLimit.resetAt === "number" && Number.isFinite(rateLimit.resetAt)
      ? rateLimit.resetAt
      : parseResetDurationMs(rateLimit.message, episode.at ?? now);
  const win = matchUsageWindow(providerId, model, usageLimitsState, now);

  const clearedByUsageLimits = Boolean(win.hasData && !win.blocked && win.observedAtMs > (episode.at ?? now) + 5_000);
  const baseTarget = msgResetAt ?? (win.blocked ? win.resetsAtMs : null);
  let resumeAtMs = null;
  if (baseTarget !== null) {
    resumeAtMs = baseTarget + SKEW_CUSHION_MS;
    if (msgResetAt === null && baseTarget <= (episode.at ?? now)) {
      resumeAtMs = Math.max(resumeAtMs, (episode.at ?? now) + RETRY_COOLDOWN_MS);
    }
  }
  const remainingMs = resumeAtMs !== null ? Math.max(0, resumeAtMs - now) : null;

  const coolingDown = Boolean(episode.lastSentAt && now - episode.lastSentAt < RETRY_COOLDOWN_MS);
  const timerElapsed = resumeAtMs !== null && now >= resumeAtMs;
  const ready = Boolean(armed && !capped && !episode.sending && !coolingDown && (clearedByUsageLimits || timerElapsed));
  const needsRefresh = Boolean(armed && !capped && !episode.refreshRequested && baseTarget !== null && now >= baseTarget - 5_000);

  return {
    armed,
    resumeAtMs,
    remainingMs,
    ready,
    needsRefresh,
    clearedByUsageLimits,
    capped,
    windowLabel: win.windowLabel,
  };
}
