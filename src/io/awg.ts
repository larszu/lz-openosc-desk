// Arbitrary waveform load (#6): the table goes in with the output off; playing it is the user's next,
// explicit action (the Output switch), never a side effect of loading.
import { checkCodes, loadPlan } from '../awg';
import { fail, get, link } from './core';
import { readGen } from './gen';

// null when the device took the table, else why not.
export async function awgLoad(codes: number[], rate: number): Promise<string | null> {
  if (link.closed) return 'not connected';
  const bad = checkCodes(codes, get().model)[0];
  if (bad) { fail(`Arbitrary waveform: ${bad}`); return bad; }
  try {
    const r = await link.run(['*CLS', ...loadPlan(codes, rate), 'SYST:ERR?'], 10000);
    const err = r.at(-1)?.text ?? 'no answer';
    if (!err.startsWith('0,')) { fail(`Arbitrary waveform → ${err}`); return err; }
    await readGen(true);
    return null;
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    if (!link.closed) fail(`Arbitrary waveform failed: ${m}`);
    return m;
  }
}
