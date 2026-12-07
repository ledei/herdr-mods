// The device picker's list: iOS simulators (the helper's `devices` event) and Android AVDs and emulators
// (`herdr-android list --json`). No imports: tested in node.

export const WARN_16K = "This Mac can't run this system image (16 KB pages).";

const booted = (d) => d.state === "Booted";
const order = (a, b) => booted(b) - booted(a) || a.name.localeCompare(b.name) || a.runtime.localeCompare(b.runtime);
// simctl's runtime id (prefix dropped), `iOS-26-4`, as `iOS 26.4`.
const runtimeName = (id) => { const i = id.indexOf("-"); return i < 0 ? id : `${id.slice(0, i)} ${id.slice(i + 1).replace(/-/g, ".")}`; };
// API level to the Android version people know (API 33 is Android 13 onwards).
const OLD_ANDROID = { 28: "Android 9", 29: "Android 10", 30: "Android 11", 31: "Android 12", 32: "Android 12L" };
function androidVersion(api) {
  if (!api) return "Android";
  if (api >= 33) return `Android ${api - 20}`;
  return OLD_ANDROID[api] ?? `API ${api}`;
}

const fromIos = (d) => ({ ...d, kind: "ios", runtime: runtimeName(String(d.runtime ?? "")) });
// The id stays the same across boots (the serial doesn't): the AVD's name, else the serial.
const fromAndroid = (r) => ({
  udid: `android:${r.avd ?? r.serial}`, kind: "android", name: r.name || r.avd || r.serial, runtime: androidVersion(r.api),
  state: r.state === "running" ? "Booted" : "Shutdown", avd: r.avd ?? null, serial: r.serial ?? null, grpc: Boolean(r.grpc),
  ...(r.pages16k ? { warn: WARN_16K } : {}),
});

/** One list, iOS first, booted first within each kind. Null until either list is in. */
export function merge(ios, android) {
  if (!ios && !android) return null;
  return [...(ios ?? []).map(fromIos).sort(order), ...(android ?? []).map(fromAndroid).sort(order)];
}

/** Only a lone booted device is chosen for you: other booted ones may be someone else's work. */
export function chosen(list) {
  const on = (list ?? []).filter(booted);
  return on.length === 1 ? on[0].udid : null;
}
