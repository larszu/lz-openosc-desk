// The browser side of the colour themes (list in store.ts, colours in index.css): applies the choice,
// remembers it, and hands canvas and uPlot code the active colours.
import { initialTheme, resolveTheme, useDev, type ThemeChoice } from './store';

const KEY = 'openosc-panel.theme'; // also read by the inline script in index.html
const osDark = matchMedia('(prefers-color-scheme: dark)');

function read() {
  const css = getComputedStyle(document.documentElement);
  // Read back through a canvas, which writes an opaque colour as #rrggbb: canvas code appends an alpha
  // byte (`${c}55`), and a production build may rewrite a colour (#ffffff → #fff, #ff0000 → red).
  const canvas = document.createElement('canvas').getContext('2d')!;
  const c = (name: string) => {
    canvas.fillStyle = css.getPropertyValue(`--color-${name}`).trim();
    return canvas.fillStyle as string;
  };
  return {
    canvas: c('canvas'), plot: c('plot'), grid: c('grid'), axis: c('axis'), chartGrid: c('chart-grid'),
    muted: c('muted'), accent: c('accent'), amber: c('amber'), success: c('success'), danger: c('danger'), fft: c('fft'), math: c('math'), onChannel: c('on-channel'),
    ch: [c('ch1'), c('ch2')],
    refs: [c('ref1'), c('ref2'), c('ref3'), c('ref4')], // the scope's live references
    trigAlpha: css.getPropertyValue('--trig-alpha').trim(),
  };
}

// Read once per theme: the scope draws every frame.
let cache: ReturnType<typeof read> | null = null;
export const colors = () => (cache ??= read());

// The DOM first, then the store: whatever redraws on `theme` must already read the new colours.
function apply(themeChoice: ThemeChoice) {
  const theme = resolveTheme(themeChoice, osDark.matches);
  document.documentElement.dataset.theme = theme;
  cache = null;
  document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')!.content = colors().canvas;
  useDev.getState().set({ theme, themeChoice });
}

// Storage can be blocked: then the choice lasts until the page is reloaded.
export function setTheme(choice: ThemeChoice) {
  apply(choice);
  try { localStorage.setItem(KEY, choice); } catch { /* not remembered */ }
}

export function loadTheme() {
  let saved: string | null = null;
  try { saved = localStorage.getItem(KEY); } catch { /* default theme */ }
  apply(initialTheme(saved));
  osDark.addEventListener('change', () => {
    if (useDev.getState().themeChoice === 'system') apply('system');
  });
}
