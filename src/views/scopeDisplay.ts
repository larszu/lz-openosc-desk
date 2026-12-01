// Y-T display options the device does not have (ideas from fletto2/zoyi_gui, reimplemented):
// - sin(x)/x: when the screen holds few samples (fast timebases), the trace between them is the
//   band-limited reconstruction a scope shows, not straight lines. Lanczos-windowed sinc over the raw
//   samples; PEAK buckets (min/max pairs) are no samples of one signal and stay as they are.
// - Persistence: earlier traces stay on screen and fade, so a rare glitch or jitter stays visible.
//   Each new frame is drawn into a layer that fades by elapsed time, cleared when the view changes.
// Pure apart from the canvas layer; scopeCanvas.ts calls in.
import type { Frame } from '../dsp';
import type { Persist } from '../store';

// At least this many pixels a sample before sin(x)/x applies: denser traces look the same either way.
export const SINC_MIN_PX = 4;
const LOBES = 8; // Lanczos window half-width in samples: flat to ~0.1 % in the passband

const sinc = (x: number) => (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x));

// The trace at each of `cols` pixel columns spanning [t0, t0 + span], interpolated with windowed
// sin(x)/x from the samples; null when it does not apply (PEAK buckets, or ≥ cols / SINC_MIN_PX samples
// on screen). A column outside the record is NaN.
export function sincColumns(f: Pick<Frame, 'volts' | 'xinc' | 'xorig' | 'lo' | 'hi'>, t0: number, span: number, cols: number): Float32Array | null {
  if (f.lo || f.hi || !(f.xinc > 0) || cols < 2) return null;
  const v = f.volts, n = v.length;
  if (span / f.xinc >= cols / SINC_MIN_PX || n < 2) return null;
  const out = new Float32Array(cols);
  for (let x = 0; x < cols; x++) {
    const p = (t0 + (x / (cols - 1)) * span - f.xorig) / f.xinc; // position in samples
    if (p < -0.5 || p > n - 0.5) { out[x] = NaN; continue; }
    const k0 = Math.max(0, Math.ceil(p - LOBES)), k1 = Math.min(n - 1, Math.floor(p + LOBES));
    let sum = 0, wsum = 0;
    for (let k = k0; k <= k1; k++) {
      const d = p - k, w = sinc(d) * sinc(d / LOBES);
      sum += v[k] * w; wsum += w;
    }
    // Normalized by the weights: near the record's ends the kernel is cut, and a DC level stays a DC level.
    out[x] = wsum !== 0 ? sum / wsum : v[Math.min(n - 1, Math.max(0, Math.round(p)))];
  }
  return out;
}

// How much of the persisted image is left after `dtMs`: exp(−dt/τ), τ the chosen time; ∞ keeps it all.
export function fadeKeep(p: Persist, dtMs: number): number {
  if (p === 'off') return 0;
  if (p === 'inf') return 1;
  return Math.exp(-Math.max(0, dtMs) / (Number(p) * 1000));
}

// The persisted traces, one layer per plot. `key` names what the layer was drawn for (size, timebase,
// V/div, offsets, channels): any change clears it, since old traces would sit at the wrong place.
export class PersistLayer {
  private layer: HTMLCanvasElement | null = null;
  private key = '';
  private frames: unknown = null;
  private at = 0;

  // Adds `frames` once (a redraw for a cursor does not add them again) and paints the layer onto g.
  paint(g: CanvasRenderingContext2D, W: number, H: number, key: string, frames: Frame[], persist: Persist, now: number, trace: (l: CanvasRenderingContext2D) => void) {
    if (persist === 'off') { this.reset(); return; }
    if (!this.layer) this.layer = document.createElement('canvas');
    const l = this.layer, lg = l.getContext('2d')!;
    const fullKey = `${W}x${H} ${key} ${persist}`;
    if (l.width !== W || l.height !== H || fullKey !== this.key) { l.width = W; l.height = H; lg.clearRect(0, 0, W, H); this.key = fullKey; this.frames = null; }
    if (frames !== this.frames && frames.length) {
      const keep = this.frames ? fadeKeep(persist, now - this.at) : 1;
      if (keep < 1) {
        // destination-out removes by the fill's alpha only; its colour does not matter.
        lg.globalCompositeOperation = 'destination-out';
        lg.globalAlpha = 1 - keep;
        lg.fillRect(0, 0, W, H);
        lg.globalCompositeOperation = 'source-over';
      }
      lg.globalAlpha = 0.45;
      trace(lg);
      lg.globalAlpha = 1;
      this.frames = frames;
      this.at = now;
    }
    g.drawImage(l, 0, 0);
  }

  reset() {
    this.key = '';
    this.frames = null;
    if (this.layer) this.layer.width = 0;
    this.layer = null;
  }
}
