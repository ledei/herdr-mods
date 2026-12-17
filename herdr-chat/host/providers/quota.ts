// Shared rate-limit and reset-countdown parsing for provider adapters.

const RATE_LIMIT_RE = /\b429\b|RESOURCE_EXHAUSTED|rate[_\s-]?limit|overloaded|usage[_\s-]?limit|too many requests|quota.{0,12}(?:reached|exceeded|exhausted|limit)/i;
const PHRASE_RE = /(?:resets?\s+(?:in|after)|try\s+again\s+in|retry(?:\s+(?:after|in))?)\s+([^.;!\n]+)/i;
const PART_RE = /(\d+)\s*(d(?:ays?)?|h(?:rs?|ours?)?|m(?:ins?|inutes?)?|s(?:ecs?|econds?)?)(?=\s*\d|$|[\s,;)!?.])/gi;

const UNIT_MS: Record<string, number> = {
  d: 86_400_000,
  h: 3_600_000,
  m: 60_000,
  s: 1_000,
};

/** Returns true when an error message/code indicates provider quota exhaustion or rate limiting. */
export function isRateLimitMessage(text: string): boolean {
  return RATE_LIMIT_RE.test(text);
}

/** Parses relative reset durations like "Resets in 39m1s" into an epoch millisecond timestamp. */
export function parseResetDurationMs(text: string, now = Date.now()): number | null {
  if (!text) return null;
  const span = PHRASE_RE.exec(text)?.[1];
  if (!span) return null;
  let total = 0;
  let matched = false;
  PART_RE.lastIndex = 0;
  for (let p = PART_RE.exec(span); p !== null; p = PART_RE.exec(span)) {
    const val = Number(p[1]);
    const key = p[2]?.[0]?.toLowerCase();
    const unit = key ? UNIT_MS[key] : undefined;
    if (Number.isFinite(val) && val >= 0 && unit) {
      total += val * unit;
      matched = true;
    }
  }
  return matched && total > 0 ? now + total : null;
}
