// Exports a Pixel Agents (MIT, github.com/pablodelucca/pixel-agents) office layout into static assets the
// Swarm Studio mod draws with Pixel Agents' own depth sorting: a base image (floor, carpet, walls and wall
// decor), one PNG per furniture instance with PA's real zY, the blocked tiles and the seats.
//
// It runs PA's real modules (layoutSerializer, furnitureCatalog, colorize, floorTiles, wallTiles, carpetTiles),
// which are pure data code. Only the PNG decoding is local, because PA's core decoder needs pngjs from PA's tree.
//   mkdir /tmp/pa-export && cd /tmp/pa-export && pnpm init && pnpm add pngjs tsx
//   cp <this file> /tmp/pa-export/ && PA=~/Documents/pixel-agents pnpm exec tsx export-pa-office.mts <layout.json> <out-dir>
// Defaults: layout swarm/scripts/office-layout.json, out swarm/mod/assets/office (resolved from PA's cwd argument).
import fs from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";

const PA = process.env.PA ?? `${process.env.HOME}/Documents/pixel-agents`;
const wv = `${PA}/webview-ui`;
// ASSETS: another assets dir (furniture/, floors/, walls/, carpets/), e.g. a plugin folder with custom furniture.
// PLAIN=1: no lofi grade, painted windows or light pass (exports the layout as PA draws it).
// DUSK=1: also write preview-dusk.png, lit like the Obsidian Pixel Agents plugin's dusk lighting (see duskLightmap).
// SCALE: preview scale (default 3). CHARS: dir with c0-<d|l|r|u>-7.png seated sprites for the preview.
const assetsDir = process.env.ASSETS ?? `${wv}/public/assets`;
const PLAIN = process.env.PLAIN === "1";
const SCALE = Number(process.env.SCALE ?? 3);
const DUSK = process.env.DUSK === "1";
// layout.dusk = true: use the Obsidian plugin's own assets as they are (no grade, no painted windows, no custom sprites)
// and bake its dusk lighting into light.png.
let PADUSK = false;
const layoutPath = process.argv[2];
const outDir = process.argv[3];
if (!layoutPath || !outDir) throw new Error("usage: export-pa-office.mts <layout.json> <out-dir>");

const T = 16;
const imp = (p: string) => import(`${wv}/src/office/${p}`);
const { buildDynamicCatalog, getCatalogEntry } = await imp("layout/furnitureCatalog.ts");
const { layoutToTileMap, layoutToFurnitureInstances, layoutToSeats, getBlockedTiles } = await imp("layout/layoutSerializer.ts");
const { setFloorSprites, getColorizedFloorSprite } = await imp("floorTiles.ts");
const { setWallSprites, getWallInstances, wallColorToHex } = await imp("wallTiles.ts");
const { setCarpetSprites, getCarpetJunctionSprite, getCarpetPaletteKey, hasCarpetSprites } = await imp("sprites/carpetTiles.ts");
const { buildFurnitureCatalog } = await import(`${PA}/core/src/assets/build.ts`);
const consts = await import(`${wv}/src/constants.ts`);

// ── PNG helpers ───────────────────────────────────────────────────────────────

const hex2 = (n: number) => n.toString(16).padStart(2, "0").toUpperCase();
function rgbaToHex(r: number, g: number, b: number, a: number): string {
  if (a < 2) return "";
  const rgb = `#${hex2(r)}${hex2(g)}${hex2(b)}`;
  return a >= 255 ? rgb : `${rgb}${hex2(a)}`;
}
function pngRegion(buf: Buffer, ox: number, oy: number, w: number, h: number): string[][] {
  const png = PNG.sync.read(buf);
  const out: string[][] = [];
  for (let y = 0; y < h; y++) {
    const row: string[] = [];
    for (let x = 0; x < w; x++) {
      const i = ((oy + y) * png.width + (ox + x)) * 4;
      row.push(rgbaToHex(png.data[i], png.data[i + 1], png.data[i + 2], png.data[i + 3]));
    }
    out.push(row);
  }
  return out;
}
const listPngs = (dir: string, re: RegExp) =>
  fs.readdirSync(dir).map((f) => ({ f, m: re.exec(f) })).filter((x) => x.m).sort((a, b) => Number(a.m![1]) - Number(b.m![1])).map((x) => x.f);

// ── Load PA assets exactly as PA's asset loader does ──────────────────────────

const floors = listPngs(`${assetsDir}/floors`, /^floor_(\d+)\.png$/i).map((f) => pngRegion(fs.readFileSync(`${assetsDir}/floors/${f}`), 0, 0, 16, 16));
const walls = listPngs(`${assetsDir}/walls`, /^wall_(\d+)\.png$/i).map((f) => {
  const buf = fs.readFileSync(`${assetsDir}/walls/${f}`);
  return Array.from({ length: 16 }, (_, m) => pngRegion(buf, (m % 4) * 16, Math.floor(m / 4) * 32, 16, 32));
});
const carpets = listPngs(`${assetsDir}/carpets`, /^carpet_(\d+)\.png$/i).map((f) => {
  const buf = fs.readFileSync(`${assetsDir}/carpets/${f}`);
  return Array.from({ length: 16 }, (_, m) => pngRegion(buf, (m % 4) * 16, Math.floor(m / 4) * 16, 16, 16));
});
setFloorSprites(floors);
setWallSprites(walls);
setCarpetSprites(carpets);

const catalog = buildFurnitureCatalog(assetsDir);
const sprites: Record<string, string[][]> = {};
for (const e of catalog) {
  const p = `${assetsDir}/${e.furniturePath}`;
  if (fs.existsSync(p)) sprites[e.id] = pngRegion(fs.readFileSync(p), 0, 0, e.width, e.height);
}
if (!buildDynamicCatalog({ catalog, sprites })) throw new Error("catalog build failed");

// ── Layout ───────────────────────────────────────────────────────────────────

const layout = JSON.parse(fs.readFileSync(layoutPath, "utf-8"));
PADUSK = layout.dusk === true;
const { cols, rows } = layout;
const W = cols * T, H = rows * T;
const tileMap = layoutToTileMap(layout);
const seatNames: Record<string, string> = layout.seatNames ?? {};

// ── RGBA canvas with source-over blit ────────────────────────────────────────

type Canvas = { w: number; h: number; d: Uint8ClampedArray };
const mk = (w: number, h: number): Canvas => ({ w, h, d: new Uint8ClampedArray(w * h * 4) });
function parseHex(s: string): [number, number, number, number] {
  return [parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16), s.length > 7 ? parseInt(s.slice(7, 9), 16) : 255];
}
function blit(c: Canvas, sprite: string[][], x0: number, y0: number, mirrored = false): void {
  for (let y = 0; y < sprite.length; y++) {
    const row = sprite[y];
    for (let xs = 0; xs < row.length; xs++) {
      const s = row[mirrored ? row.length - 1 - xs : xs];
      if (!s) continue;
      const x = x0 + xs, yy = y0 + y;
      if (x < 0 || yy < 0 || x >= c.w || yy >= c.h) continue;
      const [r, g, b, a] = parseHex(s);
      const i = (yy * c.w + x) * 4;
      const da = c.d[i + 3] / 255, sa = a / 255, oa = sa + da * (1 - sa);
      for (let k = 0; k < 3; k++) c.d[i + k] = oa === 0 ? 0 : ([r, g, b][k] * sa + c.d[i + k] * da * (1 - sa)) / oa;
      c.d[i + 3] = oa * 255;
    }
  }
}
function fill(c: Canvas, hex: string, x0: number, y0: number, w: number, h: number): void {
  blit(c, Array.from({ length: h }, () => Array(w).fill(hex)), x0, y0);
}
function savePng(file: string, c: Canvas, scale = 1): void {
  const png = new PNG({ width: c.w * scale, height: c.h * scale });
  for (let y = 0; y < c.h * scale; y++) for (let x = 0; x < c.w * scale; x++) {
    const si = (Math.floor(y / scale) * c.w + Math.floor(x / scale)) * 4, di = (y * png.width + x) * 4;
    for (let k = 0; k < 4; k++) png.data[di + k] = c.d[si + k];
  }
  fs.writeFileSync(file, PNG.sync.write(png));
}
const spriteCanvas = (sprite: string[][], mirrored: boolean): Canvas => {
  const c = mk(sprite[0].length, sprite.length);
  blit(c, sprite, 0, 0, mirrored);
  return c;
};

// ── Base: floor, carpet, walls, wall-mounted decor (PA: renderTileGrid, renderCarpetLayer, wall instances) ──

const base = mk(W, H);
const idx = (r: number, c: number) => r * cols + c;
for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
  const tile = tileMap[r][c];
  if (tile === 255) continue;
  const color = layout.tileColors?.[idx(r, c)];
  if (tile === 0) fill(base, color ? wallColorToHex(color) : consts.WALL_COLOR, c * T, r * T, T, T);
  else blit(base, getColorizedFloorSprite(tile, color ?? { h: 0, s: 0, b: 0, c: 0 }), c * T, r * T);
}
const carpetTiles = layout.carpetTiles ?? [];
if (hasCarpetSprites() && carpetTiles.length) {
  for (let jy = 0; jy <= rows; jy++) for (let jx = 0; jx <= cols; jx++) {
    const groups = new Map<string, any>();
    for (const [pc, pr] of [[jx - 1, jy - 1], [jx, jy - 1], [jx, jy], [jx - 1, jy]]) {
      if (pc < 0 || pr < 0 || pc >= cols || pr >= rows) continue;
      const t = carpetTiles[idx(pr, pc)];
      if (!t) continue;
      const color = t.color ?? consts.CARPET_DEFAULT_COLOR;
      const accent = t.accentColor ?? consts.CARPET_DEFAULT_ACCENT_COLOR;
      const paletteKey = getCarpetPaletteKey(color, accent);
      const key = `${t.variant}:${paletteKey}`;
      const order = t.order ?? 0;
      const ex = groups.get(key);
      if (!ex || order > ex.order) groups.set(key, { variant: t.variant, color, accent, paletteKey, order });
    }
    for (const g of [...groups.values()].sort((a, b) => a.order - b.order)) {
      const sp = getCarpetJunctionSprite(jx, jy, g.variant, carpetTiles, cols, rows, g.color, g.accent, g.paletteKey);
      if (sp) blit(base, sp, jx * T - T / 2, jy * T - T / 2);
    }
  }
}

const wallInstances = getWallInstances(tileMap, layout.tileColors, cols);
const instances = layoutToFurnitureInstances(layout.furniture);
// Each instance is built from one placed item, in order; remember the type per instance for the output.
const placed = layout.furniture.filter((f: any) => getCatalogEntry(f.type));
if (placed.length !== instances.length) throw new Error("instance/placement mismatch");

// Wall-mounted decor sits behind every walker (zY <= the wall's bottom), so it is baked into the base.
let wallBottom = 0;
for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) if (tileMap[r][c] === 0) wallBottom = Math.max(wallBottom, (r + 1) * T);
const baked: any[] = [], loose: any[] = [];
instances.forEach((inst: any, i: number) => {
  const entry = getCatalogEntry(placed[i].type);
  (entry.category === "wall" || entry.canPlaceOnWalls ? baked : loose).push({ inst, type: placed[i].type });
});
for (const w of wallInstances) blit(base, w.sprite, w.x, w.y);
for (const b of baked.sort((a, b) => a.inst.zY - b.inst.zY)) blit(base, b.inst.sprite, b.inst.x, b.inst.y, !!b.inst.mirrored);

// ── Lofi dusk grade, painted windows, custom sprites, lighting ───────────────

/** Darken, desaturate a little and warm every pixel; alpha is kept. */
function grade(c: Canvas): void {
  const M = [0.82, 0.62, 0.50];
  for (let i = 0; i < c.d.length; i += 4) {
    if (c.d[i + 3] === 0) continue;
    const r = c.d[i], g = c.d[i + 1], b = c.d[i + 2];
    const lum = 0.3 * r + 0.59 * g + 0.11 * b;
    for (let k = 0; k < 3; k++) {
      const v = [r, g, b][k] * 0.78 + lum * 0.22;
      c.d[i + k] = Math.min(255, Math.max(0, Math.pow(v / 255, 1.12) * 255 * M[k]));
    }
  }
}
const put = (c: Canvas, x: number, y: number, hex: string): void => {
  if (x < 0 || y < 0 || x >= c.w || y >= c.h) return;
  const [r, g, b, a] = parseHex(hex.length === 7 ? hex + "FF" : hex);
  const i = (y * c.w + x) * 4;
  c.d[i] = r; c.d[i + 1] = g; c.d[i + 2] = b; c.d[i + 3] = a;
};
const rect = (c: Canvas, x: number, y: number, w: number, h: number, hex: string): void => {
  for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) put(c, xx, yy, hex);
};

/** Wide sunset window with pines (cols 1-4) and two starry night windows (cols 15-18), painted into the back wall. */
function paintWindows(c: Canvas): void {
  const frame = (x: number, y: number, w: number, h: number) => {
    rect(c, x - 2, y - 2, w + 4, h + 4, "#1c120d");
    rect(c, x - 1, y - 1, w + 2, h + 2, "#6a4528");
  };
  // Sunset: bands of sky, sun, far hills, pines.
  const sx = 17, sy = 3, sw = 62, sh = 25;
  frame(sx, sy, sw, sh);
  const sky = ["#2e2350", "#40295a", "#5a2f62", "#7d3a66", "#a8466a", "#d4605f", "#ee8350", "#f6a655", "#fbc873"];
  for (let y = 0; y < sh; y++) {
    const band = Math.min(sky.length - 1, Math.floor((y / (sh - 5)) * sky.length));
    for (let x = 0; x < sw; x++) {
      const dither = ((x + y) & 1) === 0 && y % 3 === 0 && band > 0 ? sky[band - 1] : sky[band];
      put(c, sx + x, sy + y, dither);
    }
  }
  for (let dy = -5; dy <= 5; dy++) for (let dx = -7; dx <= 7; dx++) if (dx * dx + dy * dy <= 26) put(c, sx + 31 + dx, sy + 17 + dy, dy < 0 ? "#fbd685" : "#ffe9a8");
  for (let x = 0; x < sw; x++) {
    const hill = 18 + Math.round(2.2 * Math.sin(x / 6.5) + 1.6 * Math.sin(x / 3.1 + 1));
    for (let y = hill; y < sh; y++) put(c, sx + x, sy + y, y > hill + 1 ? "#2a1c3c" : "#3d2a52");
  }
  const pine = (px: number, base: number, h: number) => {
    for (let y = 0; y < h; y++) { const w = 1 + Math.floor((y / h) * (h / 3.4)); for (let x = -w; x <= w; x++) put(c, px + x, base - h + y, "#150f1b"); }
  };
  [[3, 26, 18], [9, 26, 13], [14, 26, 9], [51, 26, 12], [57, 26, 18], [61, 26, 10]].forEach(([x, b, h]) => pine(sx + x, sy + b - 1, h));
  rect(c, sx + 20, sy, 1, sh, "#6a4528"); rect(c, sx + 41, sy, 1, sh, "#6a4528");
  // Night windows
  for (const nx of [242, 275]) {
    const w = 29, h = 25, ny = 3;
    frame(nx, ny, w, h);
    const night = ["#14143a", "#1c1a46", "#262252", "#322a5a", "#403462"];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) put(c, nx + x, ny + y, night[Math.min(night.length - 1, Math.floor((y / h) * night.length))]);
    for (const [x, y] of [[3, 3], [9, 7], [15, 2], [21, 9], [25, 4], [6, 13], [18, 14], [12, 10]]) put(c, nx + x, ny + y, "#f1e6c8");
    for (const [x, y] of [[5, 5], [23, 6]]) { put(c, nx + x, ny + y, "#b9b4d8"); }
    for (let x = 0; x < w; x++) { const g = 20 + Math.round(1.8 * Math.sin(x / 3.2)); for (let y = g; y < h; y++) put(c, nx + x, ny + y, y === g ? "#3b5a44" : "#27412f"); }
    rect(c, nx + 14, ny, 1, h, "#6a4528"); rect(c, nx - 2, ny + h + 2, w + 4, 2, "#4a3020");
  }
}

function floorLampSprite(): Canvas {
  const c = mk(16, 32);
  for (let y = 0; y < 10; y++) {
    const half = 2 + Math.floor(y * 0.55);
    for (let x = -half; x <= half; x++) put(c, 8 + x, 3 + y, x < -half / 3 ? "#efcf9a" : x > half / 2 ? "#b98a55" : "#d9ac74");
  }
  rect(c, 6, 2, 4, 1, "#f6dfae");
  for (let x = 1; x < 15; x += 2) { put(c, x, 13, "#e8c48a"); if (x % 4 === 1) put(c, x, 14, "#c89a62"); }
  rect(c, 7, 11, 2, 2, "#ffe8a8");
  rect(c, 7, 14, 2, 14, "#4a3020"); put(c, 7, 16, "#6a4528");
  rect(c, 4, 28, 8, 2, "#2a1a10"); rect(c, 5, 27, 6, 1, "#3a2616");
  return c;
}
function deskLampSprite(): Canvas {
  const c = mk(10, 12);
  rect(c, 2, 10, 6, 2, "#2a1a10"); rect(c, 3, 9, 4, 1, "#3a2616");
  for (let i = 0; i < 6; i++) put(c, 4 - Math.floor(i / 3), 9 - i, "#4a3020");
  for (let y = 0; y < 4; y++) for (let x = -1 - y; x <= 1 + y; x++) put(c, 3 + x + 1, 1 + y, x < 0 ? "#f2cf86" : "#d09a4e");
  rect(c, 1, 0, 4, 1, "#ffe2a0"); put(c, 3, 5, "#fff0c0"); put(c, 4, 5, "#fff0c0");
  return c;
}
function tableLampSprite(): Canvas {
  const c = deskLampSprite();
  rect(c, 6, 4, 3, 2, "#e9c47e");
  return c;
}

/** Warm pools, cool window glow and a vignette, composed with plain alpha and quantised so it stays pixel art. */
function buildLight(lights: any[], w: number, h: number): Canvas {
  const out = mk(w, h);
  const over = (i: number, r: number, g: number, b: number, a: number) => {
    if (a <= 0) return;
    const oa = a + (out.d[i + 3] / 255) * (1 - a);
    for (let k = 0; k < 3; k++) out.d[i + k] = (([r, g, b][k] * a) + out.d[i + k] * (out.d[i + 3] / 255) * (1 - a)) / oa;
    out.d[i + 3] = oa * 255;
  };
  const q = (a: number, step: number) => Math.round(a / step) * step;
  for (const L of lights) {
    for (let y = Math.max(0, Math.floor(L.y - L.r)); y < Math.min(h, Math.ceil(L.y + L.r)); y++) for (let x = Math.max(0, Math.floor(L.x - L.r)); x < Math.min(w, Math.ceil(L.x + L.r)); x++) {
      const d = Math.hypot((x - L.x), (y - L.y) * 1.15) / L.r;
      if (d >= 1) continue;
      over((y * w + x) * 4, L.c[0], L.c[1], L.c[2], q(1.7 * L.a * (1 - d) * (1 - d), L.a * 0.425));
    }
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const nx = (x + 0.5) / w * 2 - 1, ny = (y + 0.5) / h * 2 - 1;
    const d = Math.min(1.4, Math.hypot(nx * 0.92, ny * 1.08));
    over((y * w + x) * 4, 6, 8, 16, q(0.58 * Math.pow(Math.max(0, d - 0.35) / 1.05, 2), 0.05));
  }
  return out;
}


/**
 * The Obsidian Pixel Agents plugin's dusk lighting (webview bundle: Nb light table, Bb/zb light list, Hb lightmap,
 * kS draw). Every pixel starts at an ambient colour; each light adds intensity * (1 - d/r)^2 * colour inside an
 * (sx, sy) stretched radius; the sum is capped at 1.3. The scene is drawn with `multiply` by min(sum, 1), then
 * `color-dodge` by (1 - 1/sum) where sum > 1. Pixels outside the floor/wall area are left alone.
 */
function duskLightmap(furniture: any[], tileMap: number[][], cols: number, rows: number, ambient?: number[], extraLights?: any[]): { mul: Float32Array; dodge: Float32Array; ok: Uint8Array } {
  const AMBIENT = ambient ?? [0.42, 0.36, 0.52], WARM = [1, 0.74, 0.42], SUNSET = [1, 0.6, 0.4], GREEN = [0.5, 1, 0.62], AMBER = [1, 0.66, 0.24], CAP = 1.3;
  const table: Record<string, any[]> = {
    FLOOR_LAMP: [{ dx: 0.5, dy: 0.6, radius: 3.4, intensity: 1, color: WARM }],
    DESK_LAMP: [{ dx: 0.65, dy: 0.6, radius: 1.9, intensity: 0.85, color: WARM }],
    SUNSET_WINDOW: [{ dx: 2, dy: 1, radius: 2.6, intensity: 1.3, color: SUNSET, sx: 1.3, sy: 0.7 }, { dx: 2, dy: 3.4, radius: 3.2, intensity: 0.7, color: SUNSET, sx: 1.15, sy: 0.8 }],
    STRING_LIGHTS: [{ dx: 1, dy: 0.5, radius: 2, intensity: 0.7, color: WARM, sx: 1.4, sy: 0.8 }],
    WALL_SHELF: [{ dx: 1.45, dy: 0.4, radius: 0.9, intensity: 0.5, color: WARM }],
  };
  const lights: any[] = [];
  for (const f of furniture) {
    const type = String(f.type).replace(/:left$/, "");
    for (const l of table[type] ?? []) lights.push({ ...l, x: f.col + l.dx, y: f.row + l.dy, sx: l.sx ?? 1, sy: l.sy ?? 1 });
    // Screens: the plugin lights a PC (or laptop) only while an agent is working at it; the preview shows them all on.
    if (type === "GRAPH_BOARD") lights.push({ x: f.col + 2, y: f.row + 2.625, radius: 1.6, intensity: 0.6, color: AMBER, sx: 1, sy: 1 });
    else if (type.startsWith("PC") && type.includes("_ON")) lights.push({ x: f.col + 0.5, y: f.row + 0.45, radius: 1.3, intensity: 0.55, color: GREEN, sx: 1, sy: 1 });
    else if (type.startsWith("LAPTOP") && type.includes("_ON")) lights.push({ x: f.col + 0.5, y: f.row + 0.5, radius: 0.9, intensity: 0.45, color: GREEN, sx: 1, sy: 1 });
  }
  // layout.extraLights: lights for hand-drawn sprites, in tile units {x, y, radius, intensity, color, sx?, sy?}
  for (const l of extraLights ?? []) lights.push({ sx: 1, sy: 1, ...l });
  const w = cols * 16, h = (rows + 1) * 16; // the map starts one tile above the room
  const sum = new Float32Array(w * h * 3);
  for (let i = 0; i < sum.length; i += 3) { sum[i] = AMBIENT[0]; sum[i + 1] = AMBIENT[1]; sum[i + 2] = AMBIENT[2]; }
  for (const l of lights) {
    const lx = l.x * 16, ly = l.y * 16, r = l.radius * 16;
    for (let y = Math.max(0, Math.floor(ly - r * l.sy) + 16); y < Math.min(h, Math.ceil(ly + r * l.sy) + 16); y++) {
      const dy = (y - 16 + 0.5 - ly) / l.sy;
      for (let x = Math.max(0, Math.floor(lx - r * l.sx)); x < Math.min(w, Math.ceil(lx + r * l.sx)); x++) {
        const d = Math.hypot((x + 0.5 - lx) / l.sx, dy);
        if (d >= r) continue;
        const k = l.intensity * (1 - d / r) ** 2, i = (y * w + x) * 3;
        sum[i] += k * l.color[0]; sum[i + 1] += k * l.color[1]; sum[i + 2] += k * l.color[2];
      }
    }
  }
  const ok = new Uint8Array(w * h), mul = new Float32Array(w * h * 3), dodge = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const tr = Math.floor((y - 16) / 16), tc = Math.floor(x / 16);
    const t = tileMap[tr]?.[tc];
    if (!((t !== undefined && t !== 255) || tileMap[tr + 1]?.[tc] === 0)) continue;
    const i = y * w + x;
    ok[i] = 1;
    for (let k = 0; k < 3; k++) {
      const v = Math.min(sum[i * 3 + k], CAP);
      mul[i * 3 + k] = Math.min(v, 1);
      dodge[i * 3 + k] = v > 1 ? 1 - 1 / v : 0;
    }
  }
  return { mul, dodge, ok };
}
function applyDusk(c: Canvas, lm: ReturnType<typeof duskLightmap>): void {
  for (let y = 0; y < c.h; y++) for (let x = 0; x < c.w; x++) {
    const li = (y + 16) * c.w + x;
    if (!lm.ok[li]) continue;
    const i = (y * c.w + x) * 4;
    for (let k = 0; k < 3; k++) {
      let v = (c.d[i + k] / 255) * lm.mul[li * 3 + k];
      const d = lm.dodge[li * 3 + k];
      if (d > 0) v = d >= 1 ? 1 : Math.min(1, v / (1 - d));
      c.d[i + k] = v * 255;
    }
  }
}

/**
 * Bakes the dusk light map into one RGBA overlay for a plain alpha-over (the mod cannot multiply or colour-dodge).
 * The darkening part is a tinted overlay that reproduces `multiply` exactly on a mid-dark reference colour; the
 * brightening part is a warm overlay that reproduces `color-dodge` on the same reference. The CSS vignette is folded in.
 */
function bakeDuskOverlay(lm: ReturnType<typeof duskLightmap>, w: number, h: number): Canvas {
  const out = mk(w, h);
  const S0 = 0.42, LIGHT = [1, 0.9, 0.75];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const li = (y + 16) * w + x, i = (y * w + x) * 4;
    const t = Math.hypot((x + 0.5 - w / 2) / (w / 2), (y + 0.5 - h / 2) / (h / 2)) / Math.SQRT2;
    const vig = 1 - 0.6 * Math.min(1, Math.max(0, (t - 0.5) / 0.5));
    const m = [1, 1, 1];
    let dodge = 0;
    if (lm.ok[li]) for (let k = 0; k < 3; k++) { m[k] = lm.mul[li * 3 + k]; dodge = Math.max(dodge, lm.dodge[li * 3 + k]); }
    for (let k = 0; k < 3; k++) m[k] *= vig;
    const mmin = Math.min(...m);
    const a1 = 1 - mmin;
    const c1 = m.map((v) => (a1 > 0 ? Math.min(1, Math.max(0, (S0 * (v - mmin)) / a1)) : 0));
    const a2 = dodge > 0 ? Math.min(0.6, ((S0 * dodge) / (1 - dodge)) / (0.9 - S0)) : 0;
    const a = a2 + a1 * (1 - a2);
    if (a < 0.004) continue;
    for (let k = 0; k < 3; k++) out.d[i + k] = Math.round(255 * ((LIGHT[k] * a2 + c1[k] * a1 * (1 - a2)) / a));
    out.d[i + 3] = Math.round(a * 255);
  }
  return out;
}

// ── Output ───────────────────────────────────────────────────────────────────

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
if (!PLAIN && !PADUSK) { grade(base); paintWindows(base); }
savePng(`${outDir}/base.png`, base);
const furniture: any[] = loose.map(({ inst, type }, n) => {
  const file = `furn-${n}.png`;
  const c = spriteCanvas(inst.sprite, !!inst.mirrored);
  if (!PLAIN && !PADUSK) grade(c);
  savePng(`${outDir}/${file}`, c);
  return { file, x: inst.x, y: inst.y, w: c.w, h: c.h, zY: inst.zY, type };
});
const extraBlocked: number[][] = [];
for (const cu of layout.custom ?? []) {
  const n = furniture.length;
  const file = `furn-${n}.png`;
  let c: Canvas, x: number, y: number, zY: number;
  if (cu.kind === "floorLamp") { c = floorLampSprite(); x = cu.col * T; y = cu.row * T; zY = y + c.h; }
  else if (cu.kind === "png") {
    // a hand-drawn sprite: {file (absolute or relative to the layout), x, y, w, h, zY, blocked}
    const f = path.resolve(path.dirname(layoutPath), cu.file);
    c = mk(cu.w, cu.h);
    blit(c, pngRegion(fs.readFileSync(f), 0, 0, cu.w, cu.h), 0, 0);
    x = cu.x; y = cu.y; zY = cu.zY;
  }
  else if (cu.kind === "deskLamp") { c = deskLampSprite(); x = cu.x; y = cu.y; zY = cu.deskRow * T + 32 + 0.5; }
  else { c = tableLampSprite(); x = cu.x; y = cu.y; zY = cu.zY; }
  savePng(`${outDir}/${file}`, c);
  furniture.push({ file, x, y, w: c.w, h: c.h, zY, type: cu.kind });
  for (const b of cu.blocked ?? []) extraBlocked.push(b);
}
const lightCanvas = PLAIN ? mk(W, H) : PADUSK ? bakeDuskOverlay(duskLightmap(layout.furniture, tileMap, cols, rows, layout.ambient, layout.extraLights), W, H) : buildLight(layout.lights ?? [], W, H);
if (!PLAIN) savePng(`${outDir}/light.png`, lightCanvas);

const seats = layoutToSeats(layout.furniture);
const FACE = ["d", "l", "r", "u"]; // PA Direction: DOWN 0, LEFT 1, RIGHT 2, UP 3
const seatOut = [...[...seats.values()].map((s: any) => ({
  col: s.seatCol, row: s.seatRow, dir: FACE[s.facingDir],
  ...(seatNames[`${s.seatCol},${s.seatRow}`] ? { name: seatNames[`${s.seatCol},${s.seatRow}`] } : {}),
})), ...(layout.extraSeats ?? [])];
const blockedSet: Set<string> = getBlockedTiles(layout.furniture);
for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) if (tileMap[r][c] === 0 || tileMap[r][c] === 255) blockedSet.add(`${c},${r}`);
for (const [bc, br] of extraBlocked) blockedSet.add(`${bc},${br}`);
// layout.unblock: tiles a decor item covers but agents may still walk (desk-top lamps sit on background desk tiles).
for (const [bc, br] of layout.unblock ?? []) blockedSet.delete(`${bc},${br}`);
const blocked = [...blockedSet].map((k) => k.split(",").map(Number)).sort((a, b) => a[1] - b[1] || a[0] - b[0]);

const out = {
  cols, rows, tile: T, base: "base.png", light: "light.png", wallTop: Math.round(wallBottom / T),
  furniture, blocked, seats: seatOut,
  charDepth: {
    rule: "A character is a drawable with zY = ch.y + tile/2 + charZYOffset, sorted ascending with every furniture zY (lower is drawn first). ch.y is the tile centre y in art px (row*16+8). Seated (state type) characters are drawn sittingOffsetPx lower; the sprite is anchored at its bottom-centre: drawX = round(ch.x - w/2), drawY = round(ch.y + sit) - spriteHeight.",
    charZYOffset: consts.CHARACTER_Z_SORT_OFFSET,
    sittingOffsetPx: consts.CHARACTER_SITTING_OFFSET_PX,
  },
  blockedRule: "Tiles are walkable unless wall/void or in blocked. Chair tiles are in blocked; PA unblocks only the walker's own seat while it paths to it (withOwnSeatUnblocked). Furniture rows listed as backgroundTiles are walkable.",
};
fs.writeFileSync(`${outDir}/layout.json`, JSON.stringify(out));

// ── Preview: base + furniture + a seated character per seat, z-sorted, at 3x ──

const prev = mk(W, H);
prev.d.set(base.d);
const charFile = (dir: string) => `${process.env.CHARS ?? `${path.dirname(layoutPath)}/../mod/assets/sprites`}/c0-${dir}-7.png`;
const drawables: { zY: number; draw: () => void }[] = [];
for (const f of furniture) {
  const sp = pngRegion(fs.readFileSync(`${outDir}/${f.file}`), 0, 0, f.w, f.h);
  drawables.push({ zY: f.zY, draw: () => blit(prev, sp, f.x, f.y) });
}
for (const s of seatOut) {
  const file = charFile(s.dir === "d" ? "d" : s.dir);
  if (!fs.existsSync(file)) continue;
  const sp = pngRegion(fs.readFileSync(file), 0, 0, 16, 32);
  const cy = s.row * T + T / 2, cx = s.col * T + T / 2;
  drawables.push({ zY: cy + T / 2 + consts.CHARACTER_Z_SORT_OFFSET, draw: () => blit(prev, sp, Math.round(cx - 8), Math.round(cy + consts.CHARACTER_SITTING_OFFSET_PX) - 32) });
}
drawables.sort((a, b) => a.zY - b.zY).forEach((d) => d.draw());
for (let i = 0; i < prev.d.length; i += 4) {
  const a = lightCanvas.d[i + 3] / 255;
  if (a === 0) continue;
  for (let k = 0; k < 3; k++) prev.d[i + k] = lightCanvas.d[i + k] * a + prev.d[i + k] * (1 - a);
}
savePng(`${outDir}/preview.png`, prev, SCALE);
if (DUSK) {
  const lit = mk(W, H);
  lit.d.set(prev.d);
  applyDusk(lit, duskLightmap(layout.furniture, tileMap, cols, rows, layout.ambient, layout.extraLights));
  savePng(`${outDir}/preview-dusk.png`, lit, SCALE);
}
console.log(`exported ${furniture.length} furniture sprites, ${baked.length} baked wall items, ${seatOut.length} seats, ${blocked.length} blocked tiles -> ${outDir}`);
