#!/usr/bin/env node
// A release's seasonal decoration, drawn into its What's new pictures: release-shots.mjs applies it with --decor, and
// pictures already taken get it from the command line, from clean copies (decorating one twice stacks the snow):
//
//   node regression/shot-decor.mjs winter clean/1.10.0-storage.webp release-notes/screenshots/1.10.0-storage.webp
//
// winter: a snow bank along the top with icicles and snowflakes in it, on a strip added above the picture so it covers
// nothing. Placed by the file's name, so a retake decorates it the same way.
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

export const DECORS = ["winter"];

/** A small seeded random, so a picture's flakes stay put between runs. */
function seeded(text) {
  let seed = [...text].reduce((sum, ch) => (sum * 31 + ch.charCodeAt(0)) >>> 0, 7);
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

function flake(x, y, r, angle) {
  const arm = `M0 0 V${-r} M0 ${-r * 0.45} l${-r * 0.28} ${-r * 0.28} M0 ${-r * 0.45} l${r * 0.28} ${-r * 0.28} M0 ${-r * 0.75} l${-r * 0.2} ${-r * 0.2} M0 ${-r * 0.75} l${r * 0.2} ${-r * 0.2}`;
  const arms = [0, 60, 120, 180, 240, 300].map((a) => `<path d="${arm}" transform="rotate(${a})"/>`).join("");
  const w = Math.max(1.5, r / 7);
  return `<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${angle.toFixed(0)})" fill="none" stroke-linecap="round">
    <g stroke="#9cc3e2" stroke-width="${w.toFixed(1)}">${arms}</g></g>`;
}

/** The winter overlay for a picture `width` × `height` with a strip `strip` high added above it: all of it drawn in
 *  the strip, so none of the picture is covered. */
function winterSvg(width, height, strip, name) {
  const random = seeded(name);
  // The bank's lower edge: a gentle wave, with icicles hanging from some of its dips, down to the strip's end.
  const waves = Math.max(6, Math.round(width / 150));
  const step = width / waves;
  let edge = `M0 0 H${width} V${strip * 0.42}`;
  const icicles = [];
  for (let i = waves; i > 0; i--) {
    const x0 = i * step;
    const x1 = (i - 1) * step;
    const low = strip * (0.5 + random() * 0.14);
    edge += ` Q${(x0 + x1) / 2} ${low * 1.3} ${x1} ${strip * (0.36 + random() * 0.1)}`;
    if (random() < 0.8) {
      const x = x1 + step * (0.3 + random() * 0.4);
      const top = low * 0.95;
      const tip = Math.min(strip * 0.98, top + strip * (0.2 + random() * 0.3));
      const half = strip * 0.06;
      icicles.push(`<path d="M${x - half} ${top} L${x + half} ${top} L${x} ${tip} Z"/>`);
    }
  }
  edge += " Z";
  // Crystals resting on the bank, spaced along it.
  const flakes = [];
  const count = Math.max(5, Math.round(width / 230));
  for (let i = 0; i < count; i++) {
    const x = (width / count) * (i + 0.2 + random() * 0.6);
    const r = strip * (0.1 + random() * 0.08);
    const y = strip * 0.04 + r + random() * Math.max(0, strip * 0.34 - 2 * r);
    flakes.push(flake(x, y, r, random() * 60));
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs><linearGradient id="snow" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#e6f1fb"/></linearGradient></defs>
  <g fill="#b3d3ec" stroke="#94bbdb" stroke-width="1">${icicles.join("")}</g>
  <path d="${edge}" fill="url(#snow)" stroke="#a9c7df" stroke-width="${Math.max(1.5, strip / 28).toFixed(1)}"/>
  ${flakes.join("\n  ")}
</svg>`;
}

/** The picture in `input` (a path or buffer) with `decor` drawn in, as a sharp pipeline to encode. `name` places it. */
export async function decorate(sharp, input, decor, name) {
  if (!DECORS.includes(decor)) throw new Error(`Unknown decor "${decor}": one of ${DECORS.join(", ")}`);
  const { data, info } = await sharp(input).raw().toBuffer({ resolveWithObject: true });
  // The strip above takes the colour of the picture's own top edge, so it reads as more of the same margin.
  const channels = info.channels;
  const at = (x) => [data[x * channels], data[x * channels + 1], data[x * channels + 2]];
  const [r, g, b] = at(Math.floor(info.width / 2));
  const strip = Math.round(info.width * 0.045);
  const extended = await sharp(input)
    .extend({ top: strip, background: { r, g, b, alpha: 1 } })
    .toBuffer();
  const svg = winterSvg(info.width, info.height + strip, strip, name);
  return sharp(extended).composite([{ input: Buffer.from(svg) }]);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [decor, from, to] = process.argv.slice(2);
  if (!decor || !from || !to) {
    console.error("Usage: node regression/shot-decor.mjs <decor> <clean picture> <output .webp>");
    process.exit(1);
  }
  const require = createRequire(import.meta.url);
  const sharp = require(path.join(path.dirname(fileURLToPath(import.meta.url)), "../backend/node_modules/sharp"));
  const pipeline = await decorate(sharp, from, decor, path.basename(to));
  await pipeline.webp({ quality: 85 }).toFile(to);
  console.log(`${to}: ${decor}`);
}
