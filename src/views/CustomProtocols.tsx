// User protocols (#33): save what the workbench found as a definition, keep them in localStorage,
// import and export them as JSON, and decode the current bytes with one.
import { useMemo, useRef, useState } from 'react';
import type { SerialByte } from '../decode/bytes';
import * as io from '../io';
import { CUSTOM_FORMAT, draftFromCluster, parseCustom, validateDef, type CustomDef } from '../protocol/custom';
import type { ChecksumHit, Tel } from '../protocol/explore';
import type { LineFrame } from '../protocol/frame';
import { Btn, Select } from '../ui';

const KEY = 'openosc.customProtocols';
const load = (): CustomDef[] => {
  try { return (JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown[]).filter((d): d is CustomDef => validateDef(d).length === 0); } catch { return []; }
};
const save = (defs: CustomDef[]) => { try { localStorage.setItem(KEY, JSON.stringify(defs)); } catch { /* storage full or blocked: the list stays in memory */ } };

export function CustomProtocols({ bytes, tels, hit, baud, frame }: { bytes: SerialByte[]; tels: Tel[]; hit: ChecksumHit | null; baud: number; frame: LineFrame }) {
  const [defs, setDefs] = useState<CustomDef[]>(load);
  const [sel, setSel] = useState(0);
  const [msg, setMsg] = useState('');
  const pick = useRef<HTMLInputElement>(null);
  const def = defs[sel];
  const update = (d: CustomDef[]) => { setDefs(d); save(d); };
  const packets = useMemo(() => (def ? parseCustom(def, bytes) : []), [def, bytes]);
  const good = packets.filter((p) => p.check !== 'bad').length;
  const saveFound = () => {
    // The largest group of equal-length telegrams on one line is the best bet for "the" telegram.
    const groups = new Map<string, number[][]>();
    for (const t of tels) groups.set(`${t.line}/${t.bytes.length}`, [...(groups.get(`${t.line}/${t.bytes.length}`) ?? []), t.bytes]);
    const biggest = [...groups.values()].sort((a, b) => b.length - a.length)[0];
    if (!biggest) { setMsg('No telegrams to build a definition from'); return; }
    const d = draftFromCluster(biggest, hit && hit.total === biggest.length ? hit : null, baud, frame, `Protocol ${defs.length + 1}`);
    update([...defs, d]); setSel(defs.length); setMsg('Saved: rename and name the fields by editing the exported JSON.');
  };
  const importFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const d = JSON.parse(await file.text()) as unknown, errs = validateDef(d);
      if (errs.length) { setMsg(`Not usable: ${errs.join('; ')}`); return; }
      update([...defs, d as CustomDef]); setSel(defs.length); setMsg(`Imported ${(d as CustomDef).name}`);
    } catch { setMsg('Not a JSON file'); }
  };
  return (
    <div className="space-y-2 rounded-md border border-border p-2">
      <h4 className="font-medium text-fg">Custom protocols</h4>
      <div className="flex flex-wrap items-center gap-2">
        <Btn disabled={!tels.length} onClick={saveFound} title="Save the largest group of telegrams as a protocol definition (sync, fields, checksum)">Save as protocol</Btn>
        <Btn onClick={() => pick.current?.click()}>Import JSON…</Btn>
        <input ref={pick} type="file" accept=".json" className="hidden" aria-label="Protocol definition file" onChange={(e) => { void importFile(e.target.files?.[0]); e.target.value = ''; }} />
        {defs.length > 0 && <Select label="Custom protocol" value={sel} options={defs.map((d, i) => ({ id: i, label: d.name }))} onChange={setSel} />}
        {def && <Btn onClick={() => io.download(`${def.name}.json`, new Blob([JSON.stringify(def, null, 2)], { type: 'application/json' }))}>Export</Btn>}
        {def && <Btn onClick={() => { update(defs.filter((_, i) => i !== sel)); setSel(0); }}>Delete</Btn>}
        {msg && <span className="text-muted">{msg}</span>}
      </div>
      {def && <p className="text-muted">{def.name} ({CUSTOM_FORMAT} v1, {def.baud} {def.frame}, {def.length} bytes): {packets.length} telegrams, {good} valid.</p>}
      {def && packets.slice(0, 40).map((p, i) => <div key={i} className={p.check === 'bad' ? 'font-mono text-danger' : 'font-mono'}>{p.t.toFixed(3)} s {p.line} {p.name} {p.detail}{p.err ? ` (${p.err})` : ''}</div>)}
    </div>
  );
}
