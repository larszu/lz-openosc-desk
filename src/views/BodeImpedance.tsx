// Bode's Impedance workspace: the same sweep through a known series R, each point's H = CH2/CH1 turned into the
// part's impedance (bodeMath.ts impedance). The shared layout, chart and sweep settings are Bode.tsx's.
import { useMemo } from 'react';
import { fmtHz, fmtStable } from '../format';
import { impedance, rHint, zResonance, type ZPt } from '../bodeMath';
import * as io from '../io';
import { axis, legendValue } from '../Plot';
import { useDev } from '../store';
import { colors } from '../theme';
import { Refusal, Row, SiField, Stat, useOhms } from '../ui';
import { BodeView, continuous, FIELD, PHASE, type ChartSpec } from './Bode';
import { N_, t } from '../i18n';

const ohm = (v: number, digits = 4) => fmtStable(v, 'Ω', digits).text;

export function Impedance() {
  const points = useDev((s) => s.bode.zPoints), r = useDev((s) => s.bodeR);
  const zs = useMemo(() => continuous(points).map((p) => impedance(p, r)), [points, r]);
  const res = useMemo(() => zResonance(zs), [zs]);
  const spec = useMemo(() => impedanceSpec(zs, res), [zs, res]);
  return (
    <BodeView spec={spec} onExport={() => exportZ(zs, r)} wiring={<Wiring />} field={<RField r={r} />}
      results={(planned) => <Results zs={zs} res={res} r={r} planned={planned} />} limits={LIMITS} />
  );
}

// The known resistor: junk or a value outside IMP_R is refused with a note, the value kept.
function RField({ r }: { r: number }) {
  const { note, commit } = useOhms((bodeR) => useDev.getState().set({ bodeR }));
  return (
    <>
      <Row label={t('Series R')}><SiField label={t('Series resistor')} value={r} fmt={(v) => ohm(v)} onCommit={commit} className={FIELD} /></Row>
      <p className="text-[11px] text-muted">{t('Measure it with the Multimeter and type that value; pick it near the |Z| you expect.')}</p>
      <Refusal text={note} />
    </>
  );
}

// |Z| (log) and its phase; the points a ratio can't measure well (bodeMath `ok`) as a second, dimmed |Z| series that
// shares each boundary point so the line joins. The cursors read the series model.
function impedanceSpec(zs: ZPt[], res: { f: number; z: number } | null): ChartSpec {
  const bad = (i: number) => zs[i] !== undefined && !zs[i].ok;
  const zWhere = (keep: (i: number) => boolean) => zs.map((p, i) => (keep(i) ? p.z : null));
  return {
    id: 'impedance', title: N_('Impedance'),
    scales: { ohm: { distr: 3, log: 10 }, ...PHASE.scales },
    axes: () => [{ ...axis(), scale: 'ohm', size: 64, values: (_u, t) => t.map((v) => (v == null ? '' : ohm(v, 2))) }, PHASE.axis()],
    series: () => [
      { label: '|Z|', scale: 'ohm', stroke: colors().ch[0], width: 2, points: { size: 4 }, value: legendValue((v) => ohm(v)) },
      { label: t('|Z| unreliable'), scale: 'ohm', stroke: colors().ch[0] + '73', width: 1.5, dash: [3, 3], points: { size: 3 }, value: legendValue((v) => ohm(v)) },
      PHASE.series(),
    ],
    data: [zs.map((p) => p.f), zWhere((i) => !bad(i)), zWhere((i) => bad(i - 1) || bad(i) || bad(i + 1)), zs.map((p) => p.th)],
    marks: [{ f: res?.f, label: 'fr' }],
    point: (i) => `${fmtHz(zs[i].f, true)} · ${pointText(zs[i])}`,
    hover: t('Hover a point (or turn on Cursors A B) for Rs, X, C or L, and D or Q.'),
  };
}

// The series model: C and D for a capacitive point, L and Q for an inductive one. Loss under the floor (bodeMath
// `lossOk`) reads as bounds: the value there is the channels' error, not the part's.
function pointText(p: ZPt) {
  const ax = Math.abs(p.x), two = (v: number) => +v.toPrecision(2);
  const rs = p.lossOk ? ohm(p.rs) : `< ${ohm(p.floor, 3)}`;
  const d = p.lossOk ? (1 / p.q).toFixed(4) : `< ${two(p.floor / ax)}`, q = p.lossOk ? p.q.toFixed(1) : `> ${two(ax / p.floor)}`;
  const model = p.x < 0 ? `C ${fmtStable(p.c, 'F', 4).text} · D ${d}` : `L ${fmtStable(p.l, 'H', 4).text} · Q ${q}`;
  return `|Z| ${ohm(p.z)} · ${p.th.toFixed(1)}° · Rs ${rs} · X ${ohm(p.x)} · ${model}${p.ok ? '' : ' · ' + t('unreliable')}`;
}

function Results({ zs, res, r, planned }: { zs: ZPt[]; res: { f: number; z: number } | null; r: number; planned: number }) {
  const hint = useMemo(() => rHint(zs, r), [zs, r]);
  return (
    <>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label={t('Series resonance')} value={res ? fmtHz(res.f, true) : '—'} tone="text-ch1" />
        <Stat label={t('|Z| there (≈ ESR)')} value={res ? ohm(res.z) : '—'} />
        <Stat label={t('Reliable points')} value={`${zs.filter((p) => p.ok).length} / ${zs.length}`} />
        <Stat label={t('Points')} value={`${zs.length} / ${planned}`} />
      </div>
      {hint && (
        <p className="text-[11px] text-muted">
          {'split' in hint ? t('|Z| spans more than one R covers (R/100 to 10 R): split the sweep.') : t('Try R ≈ {r}: R near |Z| reads |Z| and ESR best.', { r: ohm(hint.r, 2) })}
        </p>
      )}
    </>
  );
}

const LIMITS = [
  N_('Best with R near |Z|: points over 10 R, or more than 40 dB under CH1, are drawn dimmed.'),
  N_('The scope\'s input sits across the part: above ~100 kΩ you partly read the probe (×10 lightens it).'),
  N_('ESR, Q and D under the channels\' error floor (~4 % of |X| at R ≈ |X|, growing with |X|/R) read as bounds.'),
  N_('The meter\'s DC Gain calibration (Scope calibration, the ranges used) raises the ~59 R ceiling and lowers that floor.'),
  N_('AC coupled: no DC resistance point.'),
];

function Wiring() {
  return (
    <svg viewBox="0 0 280 120" className="w-full text-muted" fill="none" stroke="currentColor" strokeWidth="1.5">
      <rect x="4" y="42" width="44" height="36" rx="4" />
      <text x="26" y="64" textAnchor="middle" fill="currentColor" stroke="none" fontSize="11">GEN</text>
      <rect x="92" y="50" width="40" height="20" rx="2" />
      <text x="112" y="64" textAnchor="middle" fill="currentColor" stroke="none" fontSize="10">R</text>
      <rect x="178" y="42" width="48" height="36" rx="4" className="stroke-accent" />
      <text x="202" y="64" textAnchor="middle" className="fill-accent" stroke="none" fontSize="11">DUT</text>
      <path d="M48 60 H92 M132 60 H178 M226 60 H246 V92" />
      <path d="M238 92 H254 M241 96 H251 M244 100 H248" />
      <path d="M70 60 V20 H96" className="stroke-ch1" />
      <path d="M155 60 V20 H180" className="stroke-ch2" />
      <circle cx="70" cy="60" r="3" fill="currentColor" />
      <circle cx="155" cy="60" r="3" fill="currentColor" />
      <text x="100" y="24" className="fill-ch1" stroke="none" fontSize="11">CH1</text>
      <text x="184" y="24" className="fill-ch2" stroke="none" fontSize="11">CH2</text>
      <text x="4" y="114" fill="currentColor" stroke="none" fontSize="10">{t('CH1 before R · CH2 at the part · part to ground')}</text>
    </svg>
  );
}

function exportZ(zs: ZPt[], r: number) {
  const cell = (v: number) => (Number.isFinite(v) ? String(+v.toPrecision(6)) : '');
  const rows = zs.map((p) => [p.f, cell(p.z), p.th.toFixed(2), cell(p.rs), cell(p.x), cell(p.c), cell(p.l), p.ok ? 1 : 0, p.lossOk ? 1 : 0].join(',')).join('\n');
  const csv = `freq_hz,z_ohm,phase_deg,rs_ohm,x_ohm,c_f,l_h,reliable,loss_ok\n${rows}\n`;
  io.downloadCsv(`impedance-R${+r.toPrecision(4)}`, [csv]);
}
