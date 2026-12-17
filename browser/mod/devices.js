export const UA = {
  android:
    "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Mobile Safari/537.36",
  galaxy:
    "Mozilla/5.0 (Linux; Android 15; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Mobile Safari/537.36",
  iphone:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Mobile/15E148 Safari/604.1",
  ipad:
    "Mozilla/5.0 (iPad; CPU OS 18_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Mobile/15E148 Safari/604.1",
};

export const DEFAULT_PRESET_ID = "pixel-9";

export const DEVICE_PRESETS = [
  { id: "pixel-9", name: "Pixel 9", width: 412, height: 924, platform: "Android", ua: UA.android },
  { id: "iphone-16-pro", name: "iPhone 16 Pro", width: 402, height: 874, platform: "iOS", ua: UA.iphone },
  { id: "iphone-16", name: "iPhone 16", width: 393, height: 852, platform: "iOS", ua: UA.iphone },
  { id: "iphone-se", name: "iPhone SE", width: 375, height: 667, platform: "iOS", ua: UA.iphone },
  { id: "small-phone", name: "Small Phone", width: 320, height: 568, platform: "iOS", ua: UA.iphone },
  { id: "galaxy-s24", name: "Galaxy S24", width: 360, height: 780, platform: "Android", ua: UA.galaxy },
  { id: "ipad-mini", name: "iPad Mini", width: 768, height: 1024, platform: "iPadOS", ua: UA.ipad },
];

export function clampDim(v, fallback = 412) {
  const s = typeof v === "string" ? v.trim() : v;
  if (s === "" || s === null || s === undefined) return fallback;
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(2400, Math.max(240, Math.round(n)));
}

export function deviceFromPreset(id, { rotated = false, fit = true } = {}) {
  const preset = DEVICE_PRESETS.find((p) => p.id === id) ?? DEVICE_PRESETS.find((p) => p.id === DEFAULT_PRESET_ID) ?? DEVICE_PRESETS[0];
  return {
    id: preset.id,
    name: preset.name,
    width: preset.width,
    height: preset.height,
    platform: preset.platform,
    ua: preset.ua,
    rotated: Boolean(rotated),
    fit: fit !== false,
  };
}

export function customDevice(width, height, { platform = "Mobile", ua = UA.android, rotated = false, fit = true } = {}) {
  return {
    id: "custom",
    name: "Custom",
    width: clampDim(width, 412),
    height: clampDim(height, 924),
    platform,
    ua: typeof ua === "string" && ua ? ua : UA.android,
    rotated: Boolean(rotated),
    fit: fit !== false,
  };
}

export function effectiveSize(device) {
  if (!device) return { width: 0, height: 0 };
  return device.rotated
    ? { width: device.height, height: device.width }
    : { width: device.width, height: device.height };
}

export function fitScale(availW, availH, devW, devH, { fit = true, pad = 16 } = {}) {
  if (!fit || !(availW > 0) || !(availH > 0) || !(devW > 0) || !(devH > 0)) return 1;
  const usableW = availW > pad * 2 + 40 ? availW - pad * 2 : availW;
  const usableH = availH > pad * 2 + 40 ? availH - pad * 2 : availH;
  return Math.min(1, Math.max(0.25, Math.min(usableW / devW, usableH / devH)));
}

export function viewportOp(device, id) {
  const base = { op: "viewport", ...(id ? { id } : {}) };
  if (!device) return { ...base, off: true };
  const { width, height } = effectiveSize(device);
  return {
    ...base,
    width,
    height,
    fit: device.fit !== false,
    ua: device.ua || UA.android,
    preset: device.id,
  };
}

export function sanitizeSavedDevice(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (raw.id === "custom") {
    const w = Number(raw.width);
    const h = Number(raw.height);
    if (!Number.isFinite(w) || w <= 0 || !Number.isFinite(h) || h <= 0) return null;
    return customDevice(w, h, {
      platform: typeof raw.platform === "string" && raw.platform ? raw.platform : "Mobile",
      ua: typeof raw.ua === "string" && raw.ua ? raw.ua : UA.android,
      rotated: Boolean(raw.rotated),
      fit: raw.fit !== false,
    });
  }
  if (typeof raw.id === "string" && DEVICE_PRESETS.some((p) => p.id === raw.id)) {
    return deviceFromPreset(raw.id, { rotated: Boolean(raw.rotated), fit: raw.fit !== false });
  }
  return null;
}
