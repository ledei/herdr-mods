// What the providers show of their quota, from the numbers the usage-limits panel saves in shared.json. Nothing is
// guessed: a provider without a fresh, readable report is "not shown", and that never stops an agent.
import fs from 'node:fs';
import path from 'node:path';

const KEYS = { claude: 'claude', codex: 'codex', agy: 'antigravity' };
const FRESH_MS = 60 * 60 * 1000; // the panel asks about every 5 minutes; older than an hour means nobody asks any more
const OTHER_MAKERS = /claude|opus|sonnet|haiku|gpt|openai/i;

export function readUsage(appHome) {
  try { return JSON.parse(fs.readFileSync(path.join(appHome, 'shared.json'), 'utf8'))['usage-limits.state'] ?? null; } catch { return null; }
}

/** A moment as the person reads it, in local time: "2026-12-27 10:35". */
export const clock = (ms) => new Date(ms).toLocaleString('sv-SE', { dateStyle: 'short', timeStyle: 'short' });

/** { shown: false, why } or { shown: true, observedAt, windows: [{ id, name, usedPercent, resetsAt }] }, times in ms. */
export function quotaOf(usage, provider, now) {
  const bucket = usage?.[KEYS[provider]];
  const report = [bucket?.report, bucket?.lastGood].find((r) => r?.status === 'ok' && Array.isArray(r.windows));
  if (!report) return { shown: false, why: 'the provider does not show it' };
  const observedAt = report.observedAt * 1000;
  if (!(Math.abs(now - observedAt) < FRESH_MS)) return { shown: false, why: 'the last numbers are too old' };
  const windows = report.windows.filter((w) => Number.isFinite(w?.percent)).map((w) => ({
    id: String(w.id ?? ''),
    name: String(w.long ?? w.short ?? w.id ?? ''),
    usedPercent: w.percent,
    resetsAt: Number.isFinite(w.resetsAt) ? w.resetsAt * 1000 : null,
  }));
  return windows.length ? { shown: true, observedAt, windows } : { shown: false, why: 'the provider does not show it' };
}

// One model's own limit counts only for that model; Antigravity has separate limits for Gemini and for other makers.
function counts(window, provider, model) {
  const own = /^\w+_scoped:(.+)$/.exec(window.id)?.[1];
  if (own) return String(model ?? '').toLowerCase().includes(own.toLowerCase());
  if (provider === 'agy' && /^(3p|gemini)-/.test(window.id)) return window.id.startsWith('3p-') === OTHER_MAKERS.test(model ?? '');
  return true;
}

/** quotaOf with only the windows that count for one of these models. */
export function shownFor(usage, provider, models, now) {
  const quota = quotaOf(usage, provider, now);
  return quota.shown ? { ...quota, windows: quota.windows.filter((w) => models.some((m) => counts(w, provider, m))) } : quota;
}

/** When this provider and model can go on, if the provider shows that their quota is used up: { until, text }. Else null. */
export function usedUp(usage, provider, model, now) {
  const full = (quotaOf(usage, provider, now).windows ?? []).filter((w) => w.usedPercent >= 100 && w.resetsAt > now && counts(w, provider, model));
  if (!full.length) return null;
  const last = full.reduce((a, b) => (b.resetsAt > a.resetsAt ? b : a));
  return { until: last.resetsAt, text: `the quota of ${provider} (${last.name}) is used up and returns ${clock(last.resetsAt)}` };
}
