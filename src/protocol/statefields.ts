// The change tracking the per-device state tables share (viscastate.ts, pelcostate.ts): which
// field changed at which state update, and which of them count as recent.

// changedAt: t of the last change of any field (null: nothing known yet); at: the state update
// number of each field's last change.
export type Tracked<F extends string> = { changedAt: number | null; at: Partial<Record<F, number>> };

// A field changes when its value differs from the stored one, first value included: a row exists
// before anything is known about it. n: the number this update gets if it changes anything.
export function applyPatch<F extends string>(s: Tracked<F> & Record<F, unknown>, patch: Partial<Record<F, unknown>>, t: number, n: number): boolean {
  let any = false;
  for (const [f, v] of Object.entries(patch) as [F, unknown][]) {
    if (JSON.stringify(s[f]) === JSON.stringify(v)) continue;
    Object.assign(s, { [f]: v });
    s.at[f] = n;
    any = true;
  }
  if (any) s.changedAt = t;
  return any;
}

// The fields that changed within the last `recent` of `n` state updates.
export const recentFields = <F extends string>(at: Partial<Record<F, number>>, n: number, recent: number) =>
  new Set((Object.keys(at) as F[]).filter((f) => n - (at[f] ?? -Infinity) < recent));
