import { LTC_NOTE, type LtcNote } from '../analysis/ltc';
import { ltcMismatches, sonyLtcBad, sonyLtcLine, type SonyLtc } from '../protocol/sony9ltc';

const fmtT = (t: number) => `${(t * 1000).toFixed(3)} ms`;
const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

// The deck's 9-pin time against house LTC in one line (red when off), and the newest replies that
// were not in sync. note: why the LTC channel gave no frames, shown in place of the comparison.
export function SonyLtcLine({ result, note }: { result: SonyLtc | null; note: LtcNote | null }) {
  if (!result) return null;
  const s = result.summary, off = ltcMismatches(result.rows);
  return (
    <div className="space-y-1.5 text-xs">
      <p className={sonyLtcBad(s) ? 'text-danger' : 'text-muted'}>
        {sonyLtcLine(s)}{s.kind === 'no-ltc' && note && <span> · {LTC_NOTE[note]}</span>}
      </p>
      {off.length > 0 && s.kind !== 'no-ltc' && (
        <div className="max-h-48 overflow-auto rounded-md border border-border">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-surface text-muted">
              <tr>{['Time', 'Deck TC', 'House LTC', 'Offset'].map((h) => <th key={h} className="px-2 py-1 font-medium">{h}</th>)}</tr>
            </thead>
            <tbody>
              {off.map((r, i) => (
                <tr key={i} className="border-t border-border">
                  <td className="px-2 py-1 font-mono whitespace-nowrap text-muted tabular-nums">{fmtT(r.t)}</td>
                  <td className="px-2 py-1 font-mono text-fg tabular-nums">{r.deck}</td>
                  <td className="px-2 py-1 font-mono text-fg tabular-nums">{r.ltc}</td>
                  <td className="px-2 py-1 text-fg tabular-nums">{r.offset === null ? <span className="text-amber">{r.note}</span> : `${signed(r.offset)} fr`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
