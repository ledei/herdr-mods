// Renders the six default Pixel Agents characters to 128x96 sheets (MIT, github.com/pablodelucca/pixel-agents).
// Needs a Pixel Agents checkout plus pngjs and tsx, which this repo does not depend on:
//   mkdir /tmp/pa-render && cd /tmp/pa-render && pnpm init && pnpm add pngjs tsx
//   cp <this file> /tmp/pa-render/ && PA=~/Documents/pixel-agents pnpm exec tsx render-pa-sheets.mts <out-dir>
// Output sheet-0..5.png. Then run swarm/scripts/slice-sprites.mjs.
import fs from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";

const PA = process.env.PA ?? `${process.env.HOME}/Documents/pixel-agents`;
const wv = `${PA}/webview-ui`;
const { DEFAULT_CHARACTER_PROFILES } = await import(`${PA}/core/src/defaultCharacterProfiles.ts`);
const { CharacterRenderer } = await import(`${wv}/src/characters/renderer.ts`);
const { EYE_FOLDERS } = await import(`${wv}/src/characters/slots.ts`);
const { decodeWardrobe, parseWardrobeManifest } = await import(`${wv}/src/characters/wardrobe.ts`);

const art = `${wv}/src/characters/art`;
const files = new Map();
for (const f of fs.readdirSync(art, { recursive: true, encoding: "utf-8" })) {
  if (!f.endsWith(".png")) continue;
  const img = PNG.sync.read(fs.readFileSync(path.join(art, f)));
  files.set(f.split(path.sep).join("/").replace(/\.png$/, ""), {
    width: img.width, height: img.height, data: new Uint8ClampedArray(img.data),
  });
}
const manifest = parseWardrobeManifest(JSON.parse(fs.readFileSync(`${art}/wardrobe.json`, "utf-8")));
const renderer = new CharacterRenderer(decodeWardrobe(manifest, files, EYE_FOLDERS));
const out = process.argv[2];
fs.mkdirSync(out, { recursive: true });
DEFAULT_CHARACTER_PROFILES.forEach((p, i) => {
  const png = new PNG({ width: 128, height: 96 });
  png.data = Buffer.from(renderer.buildSheet(p));
  fs.writeFileSync(`${out}/sheet-${i}.png`, PNG.sync.write(png));
  console.log(i, p.name);
});
