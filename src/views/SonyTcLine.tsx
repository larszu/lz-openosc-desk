import { TC_RATES, tcBad, tcLine, type TcRate, type TcTrack } from '../protocol/sony9tc';
import { Select } from '../ui';

const rateLabel = (r: TcRate) => (r.endsWith('DF') ? r : `${r} fps`);
const RATE_OPTIONS = TC_RATES.map((r) => ({ id: r.id, label: rateLabel(r.id) }));

// Sony 9-pin timecode continuity in one line with the frame rate it is counted at. Red when any
// reply was flagged; the guess shows when the PLAY stretches fit another rate better.
export function SonyTcLine({ track, rate, onRate }: { track: TcTrack | null; rate: TcRate; onRate: (r: TcRate) => void }) {
  const text = track ? tcLine(track) : '';
  if (!track || !text) return null;
  const guess = track.guess && track.guess !== rate ? track.guess : null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <Select label="Timecode rate" value={rate} options={RATE_OPTIONS} onChange={onRate} />
      <span className={tcBad(track.summary) ? 'text-danger' : 'text-muted'}>{text}</span>
      {guess && <span className="text-amber">· looks like {rateLabel(guess)}</span>}
      {track.untimed && <span className="text-muted">· jumps and freezes need captured byte times; pasted hex has none</span>}
    </div>
  );
}
