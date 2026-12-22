// Alert tones: High one short high beep, Low two low ones. One table for the browser and the meter's buzzer
// (`SYST:WIRE:BUZZ` takes Hz,ms pairs, 0 Hz = rest), so the two can't drift. A missing or blocked AudioContext
// stays silent: what the alert is about is on screen.
export type Alert = 'high' | 'low';
export const NOTES: Record<Alert, [hz: number, ms: number][]> = {
  high: [[1760, 120]],
  low: [[330, 120], [0, 80], [330, 120]],
};

let ctx: AudioContext | null = null;

// Safari starts a context only inside a click (Chrome: after any click on the page), and iOS only once a sound
// played in it: the Sound checkboxes call this, a reading never could.
export function unlockTone() {
  try {
    ctx ??= new AudioContext();
    void ctx.resume().catch(() => {});
    const silent = ctx.createBufferSource();
    silent.buffer = ctx.createBuffer(1, 1, 22050);
    silent.connect(ctx.destination);
    silent.start();
  } catch { /* no audio */ }
}

export function tone(kind: Alert) {
  try {
    const c = (ctx ??= new AudioContext());
    const play = () => {
      let at = 0;
      for (const [hz, ms] of NOTES[kind]) {
        if (hz) beep(c, hz, at, ms / 1000);
        at += ms / 1000;
      }
    };
    // Safari pauses a running context ('interrupted') while the tab is hidden: beep once it runs again.
    if (c.state === 'running') play();
    else void c.resume().then(play).catch(() => {});
  } catch { /* no audio */ }
}

function beep(c: AudioContext, hz: number, at: number, len: number) {
  const osc = c.createOscillator(), gain = c.createGain(), t = c.currentTime + at;
  osc.frequency.value = hz;
  gain.gain.setValueAtTime(0.15, t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + len); // no click at the end
  osc.connect(gain).connect(c.destination);
  osc.start(t);
  osc.stop(t + len);
}
