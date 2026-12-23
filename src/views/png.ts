// PNG export shared by Scope and Bode: the plot canvases as on screen, stacked on the plot background, with
// coloured text rows under them, each row wrapped to the image width. No theme import: the checks load this file.
import { download } from '../io/core';

export type PngRow = { parts: string[]; sep: string; color: string };

const FONT = (dpr: number) => `${11 * dpr}px "Geist Mono Variable", monospace`;

// Greedy line breaking of `parts` joined by `sep` to at most `width` canvas pixels.
export function wrap(g: Pick<CanvasRenderingContext2D, 'measureText'>, parts: string[], sep: string, width: number) {
  const lines: string[] = [];
  for (const part of parts) {
    const joined = lines.length ? `${lines.at(-1)}${sep}${part}` : part;
    if (lines.length && g.measureText(joined).width <= width) lines[lines.length - 1] = joined;
    else lines.push(part);
  }
  return lines;
}

export function savePng(canvases: HTMLCanvasElement[], rows: PngRow[], bg: string, name: string) {
  const dpr = devicePixelRatio || 1, pad = 8 * dpr, row = 16 * dpr;
  const W = Math.max(...canvases.map((c) => c.width)), top = canvases.reduce((h, c) => h + c.height, 0);
  const out = document.createElement('canvas'), g = out.getContext('2d')!;
  g.font = FONT(dpr);
  const lines = rows.flatMap(({ parts, sep, color }) => wrap(g, parts, sep, W - 2 * pad).map((text) => ({ text, color })));
  out.width = W; // resizing resets the context
  out.height = top + lines.length * row + 2 * pad;
  g.fillStyle = bg;
  g.fillRect(0, 0, out.width, out.height);
  let y = 0;
  for (const c of canvases) { g.drawImage(c, 0, y); y += c.height; }
  g.font = FONT(dpr);
  lines.forEach(({ text, color }, i) => { g.fillStyle = color; g.fillText(text, pad, top + pad + row * (i + 0.75)); });
  out.toBlob((b) => b && download(name, b), 'image/png');
}
