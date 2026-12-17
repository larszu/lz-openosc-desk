// The Test workspace's verdict tones: PASS one short high beep, FAIL two low ones. A missing or blocked
// AudioContext stays silent: the verdict is on screen.
let ctx: AudioContext | null = null;

// Safari starts a context only inside a click (Chrome: after any click on the page), and iOS only once a sound
// played in it: the Sound checkbox calls this, a reading never could.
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

export function tone(kind: 'PASS' | 'FAIL') {
  try {
    const c = (ctx ??= new AudioContext());
    const play = () => {
      const beeps = kind === 'PASS' ? [[1760, 0]] : [[330, 0], [330, 0.2]];
      for (const [hz, at] of beeps) beep(c, hz, at, 0.12);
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
