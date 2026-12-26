// The Bode result tiles as text cells: the tiles on screen and the PNG's text rows read the same cells.
// `tone`: the tile's value colour class.
import { fmtHz, fmtStable } from '../format';
import type { BodePt, BodeResults, ZPt } from '../bodeMath';
import { t } from '../i18n';

export type Cell = { label: string; value: string; tone?: string };

export const ohm = (v: number, digits = 4) => fmtStable(v, 'Ω', digits).text;
const hzOrDash = (f: number | null) => (f === null ? '—' : fmtHz(f, true));
const atHz = (v: string, f: number) => `${v} @ ${fmtHz(f, true)}`;

// The meter's result set, f1/f2 labelled with what they are 3 dB under (or why there is nothing to be under), then
// roll-off and progress. '—': not crossed.
export function sweepCells(res: BodeResults, n: number, planned: number): Cell[] {
  const notch = res.centre?.notch;
  const under = (r: BodeResults['ref'][number]) => ({ passband: t('−3 dB vs passband'), peak: t('−3 dB vs peak'), notch: t('notch −3 dB'),
    start: t('no passband: start lower'), stop: t('no passband: stop higher') })[r];
  return [
    { label: notch ? t('Notch (f0)') : t('Peak (f0)'), value: res.centre ? atHz(`${res.centre.db.toFixed(2)} dB`, res.centre.f) : '—', tone: 'text-ch1' },
    { label: t('f1 ({under})', { under: under(res.ref[0]) }), value: hzOrDash(res.f1) },
    { label: t('f2 ({under})', { under: under(res.ref[1]) }), value: hzOrDash(res.f2) },
    { label: notch ? t('Notch width') : t('Bandwidth'), value: hzOrDash(res.bw) },
    { label: t('Gain margin'), value: res.gm ? atHz(`${res.gm.v.toFixed(1)} dB`, res.gm.f) : '—' },
    { label: t('Phase margin'), value: res.pm ? atHz(`${res.pm.v.toFixed(1)}°`, res.pm.f) : '—', tone: 'text-ch2' },
    { label: t('Roll-off (last decade)'), value: res.slope !== null ? `${res.slope.toFixed(1)} dB/dec` : '—' },
    { label: t('Points'), value: `${n} / ${planned}` },
  ];
}

export function zCells(zs: ZPt[], res: { f: number; z: number } | null, planned: number): Cell[] {
  return [
    { label: t('Series resonance'), value: res ? fmtHz(res.f, true) : '—', tone: 'text-ch1' },
    { label: t('|Z| there (≈ ESR)'), value: res ? ohm(res.z) : '—' },
    { label: t('Reliable points'), value: `${zs.filter((p) => p.ok).length} / ${zs.length}` },
    { label: t('Points'), value: `${zs.length} / ${planned}` },
  ];
}

// The two Bode CSVs (refFromCsv in bodeRefs.ts reads them back).
export const sweepCsv = (pts: BodePt[]) => `freq_hz,gain_db,phase_deg\n${pts.map((p) => `${p.f},${p.db.toFixed(3)},${p.ph.toFixed(2)}`).join('\n')}\n`;
export function zCsv(zs: ZPt[]) {
  const cell = (v: number) => (Number.isFinite(v) ? String(+v.toPrecision(6)) : '');
  const rows = zs.map((p) => [p.f, cell(p.z), p.th.toFixed(2), cell(p.rs), cell(p.x), cell(p.c), cell(p.l), p.ok ? 1 : 0, p.lossOk ? 1 : 0].join(',')).join('\n');
  return `freq_hz,z_ohm,phase_deg,rs_ohm,x_ohm,c_f,l_h,reliable,loss_ok\n${rows}\n`;
}

// One PNG text part per cell.
export const cellText = (c: Cell) => `${c.label} ${c.value}`;
