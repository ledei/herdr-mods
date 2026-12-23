// The contrast of a text against the screenshot of what is behind it.

const linear = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const light = (r, g, b) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);

/** True when two screenshots are the same inside the boxes. */
export function same(one, two, boxes) {
  return boxes.every((box) => {
    for (let y = Math.ceil(box.top); y < Math.min(Math.floor(box.bottom), one.h); y++) {
      const from = (y * one.w + Math.ceil(box.left)) * 4, to = (y * one.w + Math.min(Math.floor(box.right), one.w)) * 4;
      if (to > from && !one.rgba.subarray(from, to).equals(two.rgba.subarray(from, to))) return false;
    }
    return true;
  });
}

/** img: decodePng's {w, rgba}; colour: [r, g, b, alpha]; boxes in board px. The ratio at the worst 2 % of the pixels
 *  (a single stray pixel says nothing), with the two colours there; null when the boxes hold no pixel. */
export function contrast(img, colour, boxes) {
  const [r, g, b, a] = colour;
  const found = [];
  for (const box of boxes) {
    for (let y = Math.ceil(box.top); y < Math.min(Math.floor(box.bottom), img.h); y++) {
      for (let x = Math.ceil(box.left); x < Math.min(Math.floor(box.right), img.w); x++) {
        const o = (y * img.w + x) * 4, bg = [img.rgba[o], img.rgba[o + 1], img.rgba[o + 2]];
        const fg = [r * a + bg[0] * (1 - a), g * a + bg[1] * (1 - a), b * a + bg[2] * (1 - a)];
        const one = light(...fg), two = light(...bg);
        found.push({ ratio: (Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05), fg, bg });
      }
    }
  }
  found.sort((p, q) => p.ratio - q.ratio);
  return found[Math.floor(found.length * 0.02)] ?? null;
}
