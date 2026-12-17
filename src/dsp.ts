// The fork's old import path for the signal maths, now split by subject upstream (fft, meas, stats, frame,
// bodeMath). One place re-exports them so the fork's analyses, agent tools and checks keep their imports.
// FFT_NOTE: the plain-English text of each FFT note, for the agent's fft tool (the panel has its own, translated).
import type { FftNote } from './fft';

export * from './bodeMath';
export * from './fft';
export * from './frame';
export * from './meas';
export * from './stats';

const FFT_NOTE: Record<FftNote, string> = {
  partial: 'Analysing the middle {n} % of the screen. For all of it, set Analyze → Acquisition → Deep memory to "Longer record" on the device (switch to Local if its keys are locked).',
  partialLink: 'Analysing the middle {n} % of the screen: a wireless link carries a shorter record.',
  clipped: 'Signal clipped: some peaks are false. Raise volts/div or move the trace.',
  small: 'Signal small: weak peaks may be false. Lower volts/div.',
  few: 'Too few samples: use a slower timebase.',
  low: 'Strongest signal too low to measure: use a slower timebase.',
  limit: 'Strongest signal at the frequency limit: use a faster timebase.',
  periods: '≈ Fewer than 5 periods on screen: the level is rough. A slower timebase helps.',
  rect: '≈ Rect window: values are rough. Use Hann for most signals.',
  beyond: 'Strongest peak is outside the view: choose Full.',
  thdSmall: 'THD: the signal is too small to measure its harmonics.',
  thdLimit: 'THD: harmonics above the frequency limit are not measured.',
};
export const fftNoteText = (id: FftNote, samples: number, screen: number) =>
  FFT_NOTE[id].replace('{n}', String(Math.round((100 * samples) / screen)));
