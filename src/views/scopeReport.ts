// Gathers what the Scope view shows into a report (src/report.ts) and saves it as HTML (#81).
import { dmmScale, DMM_FUNCS, vdiv } from '../device';
import { MEAS_KEYS, stdDev } from '../dsp';
import { fmtTime, fmtVolt } from '../format';
import * as io from '../io';
import { buildReport } from '../report';
import { useDev } from '../store';
import { dmmFormat } from './screens';
import { trigText } from './ScopeTrigger';

const num = (v: number | undefined) => (v === undefined || !Number.isFinite(v) ? '—' : String(+v.toPrecision(5)));

export function reportDoc(canvas: HTMLCanvasElement) {
  const s = useDev.getState();
  const settings: [string, string][] = [
    ['Timebase', `${fmtTime(s.caps.scope.timebases[s.scope.tb])}/div`],
    ['Trigger', trigText(s.scope.trig)],
    ['Sweep', s.scope.sweep],
    ['Memory depth', String(s.scope.mdepth)],
    ['Sample rate', s.scopeStatus.srate ? `${num(s.scopeStatus.srate)} Sa/s` : '—'],
    ...s.scope.ch.map((c, i): [string, string] => [`CH${i + 1}`, c.on ? `${fmtVolt(vdiv(c))}/div, ${c.coup}, ${c.probe}x probe` : 'off']),
  ];
  const [m0, m1] = io.scopeData.meas;
  const meas = m0 || m1 ? { head: ['Measurement', 'CH1', 'CH2'], rows: MEAS_KEYS.map((k) => [k, num(m0?.[k]), num(m1?.[k])]) } : null;
  const n = s.dstats.n;
  const fn = s.recorded?.func ?? s.dmm.func;
  const sc = dmmScale(fn, s.ranges[s.dmm.range], s.fahrenheit);
  const fmt = (x: number) => Object.values(dmmFormat(s.caps, fn)(x, sc, 2)).join(' ');
  const label = DMM_FUNCS.find((f) => f.id === fn)?.label ?? fn;
  const dmm: [string, string][] | null = n
    ? [['Function', label], ['Readings', String(n)], ['Average', fmt(s.dstats.mean)], ['Minimum', fmt(s.dstats.min)], ['Maximum', fmt(s.dstats.max)], ['Std dev', fmt(stdDev(s.dstats))]]
    : null;
  const html = buildReport({ title: 'OpenOSC measurement report', date: new Date(), device: s.idn, image: canvas.toDataURL('image/png'), settings, meas, dmm });
  io.download(`report-${Date.now()}.html`, new Blob([html], { type: 'text/html' }));
}
