// User-defined protocols (#33): what a workbench session found (sync bytes, fixed length, named
// fields, a checksum) saved as a small versioned JSON and decoded into the same Packet[] as the
// built-in decoders. Pure; the storage and the file import/export live in the view.
import type { SerialByte } from '../decode/bytes';
import { ALGOS, type ChecksumHit } from './explore';
import { byteTime, hx, resync, telegrams, toPackets, type Draft, type LineFrame } from './frame';
import type { Packet } from './types';

export const CUSTOM_FORMAT = 'lz-openosc-protocol';
const FRAMES: readonly string[] = ['8N1', '8E1', '8O1', '8N2'];

type Field = { name: string; offset: number; size: 1 | 2; endian?: 'be' | 'le'; values?: Record<string, string> };
export type CustomDef = {
  format: typeof CUSTOM_FORMAT; version: 1; name: string; baud: number; frame: LineFrame;
  length: number; // fixed telegram length in bytes
  sync?: number[]; // the leading bytes of every telegram
  nameField?: string; // the field whose value name (or hex) names the telegram
  checksum?: { algo: string; start: number; end: number; at: number; order?: 'le' | 'be' }; // end exclusive
  fields: Field[];
};

// What is wrong with a definition, in words; empty means usable.
export function validateDef(d: unknown): string[] {
  const e: string[] = [];
  const x = d as Partial<CustomDef> | null;
  if (!x || typeof x !== 'object') return ['not a protocol definition'];
  if (x.format !== CUSTOM_FORMAT || x.version !== 1) e.push(`format must be "${CUSTOM_FORMAT}" version 1`);
  if (!x.name || typeof x.name !== 'string') e.push('name is missing');
  if (!(typeof x.baud === 'number' && x.baud > 0)) e.push('baud must be a positive number');
  if (!x.frame || !FRAMES.includes(x.frame)) e.push(`frame must be one of ${FRAMES.join(', ')}`);
  const len = x.length;
  if (!(Number.isInteger(len) && len! >= 1 && len! <= 255)) { e.push('length must be a whole number of bytes (1 to 255)'); return e; }
  if (x.sync?.some((b, i) => !(b >= 0 && b <= 255) || i >= len!)) e.push('sync bytes must be 0..255 and fit in the length');
  const used = new Array<string | null>(len!).fill(null);
  (x.sync ?? []).forEach((_, i) => { used[i] = 'sync'; });
  const claim = (what: string, from: number, size: number) => {
    for (let i = from; i < from + size; i++) {
      if (i < 0 || i >= len!) { e.push(`${what} reaches outside the ${len!}-byte telegram`); return; }
      if (used[i]) { e.push(`${what} overlaps ${used[i]} at byte ${i}`); return; }
      used[i] = what;
    }
  };
  for (const f of x.fields ?? []) {
    if (!(f.size === 1 || f.size === 2)) e.push(`field ${f.name}: size must be 1 or 2`);
    else claim(`field ${f.name}`, f.offset, f.size);
  }
  if (x.nameField && !x.fields?.some((f) => f.name === x.nameField)) e.push(`nameField ${x.nameField} is not a field`);
  if (x.checksum) {
    const a = ALGOS.find((g) => g.id === x.checksum!.algo);
    if (!a) e.push(`unknown checksum algorithm ${x.checksum.algo}`);
    else {
      claim('the checksum', x.checksum.at, a.width);
      if (!(x.checksum.start >= 0 && x.checksum.end > x.checksum.start && x.checksum.end <= len!)) e.push('checksum range is outside the telegram');
    }
  }
  return e;
}

const value = (v: number[], f: Field) => (f.size === 1 ? v[f.offset] : f.endian === 'le' ? v[f.offset] | (v[f.offset + 1] << 8) : (v[f.offset] << 8) | v[f.offset + 1]);
const valueName = (f: Field, n: number) => f.values?.[`0x${hx(n, f.size * 2)}`] ?? f.values?.[String(n)];

function checkOk(d: CustomDef, v: number[]): boolean {
  if (!d.checksum) return true;
  const a = ALGOS.find((g) => g.id === d.checksum!.algo)!, c = d.checksum, got = a.fn(v.slice(c.start, c.end));
  const at = v.slice(c.at, c.at + a.width);
  const have = a.width === 1 ? at[0] : (c.order ?? 'be') === 'le' ? at[0] | (at[1] << 8) : (at[0] << 8) | at[1];
  return got === have;
}

export function parseCustom(def: CustomDef, bytes: SerialByte[]): Packet[] {
  const errs = validateDef(def);
  if (errs.length) throw new Error(errs[0]);
  const sync = def.sync ?? [];
  return telegrams(bytes, byteTime(def.baud, def.frame)).flatMap((tel) => {
    const v = tel.map((b) => b.value);
    const size = (i: number) => (sync.every((s, k) => v[i + k] === s) ? def.length : null);
    const drafts = resync(v.length, size, (i, n) => checkOk(def, v.slice(i, i + n))).map(({ from, to, ok }): Draft => {
      if (!ok) return { from, to, kind: 'unknown', name: 'Unknown', detail: '', check: 'bad', err: size(from) === null ? 'no sync' : to - from < def.length ? `incomplete: ${to - from} of ${def.length} bytes` : 'checksum error' };
      const f = v.slice(from, to), shown = def.fields.map((fl) => {
        const n = value(f, fl);
        return { fl, n, text: `${fl.name} ${valueName(fl, n) ?? `0x${hx(n, fl.size * 2)}`}` };
      });
      const nf = shown.find((s) => s.fl.name === def.nameField);
      return { from, to, kind: 'command', check: def.checksum ? 'ok' : 'none', name: nf ? valueName(nf.fl, nf.n) ?? `0x${hx(nf.n, nf.fl.size * 2)}` : def.name, detail: shown.filter((s) => s !== nf).map((s) => s.text).join(' · ') };
    });
    return toPackets('custom', tel, drafts);
  });
}

// A starting definition from the telegrams of one cluster (same length) and a checksum hit the workbench
// found: constant leading bytes become the sync, the other offsets 1-byte fields, enum-like ones
// with their seen values listed for the user to name.
export function draftFromCluster(tels: number[][], hit: ChecksumHit | null, baud: number, frame: LineFrame, name = 'My protocol'): CustomDef {
  const len = tels[0]?.length ?? 0;
  const seen = Array.from({ length: len }, (_, i) => new Set(tels.map((t) => t[i])));
  let s = 0;
  while (s < len && seen[s].size === 1 && s < 3) s++;
  const checkBytes = new Set(hit ? Array.from({ length: hit.width }, (_, k) => hit.checkAt + k) : []);
  const fields: Field[] = [];
  for (let i = s; i < len; i++) {
    if (checkBytes.has(i)) continue;
    const vals = [...seen[i]].sort((a, b) => a - b);
    fields.push({ name: `byte ${i}`, offset: i, size: 1, ...(vals.length > 1 && vals.length <= 8 ? { values: Object.fromEntries(vals.map((x) => [`0x${hx(x, 2)}`, `0x${hx(x, 2)}`])) } : {}) });
  }
  return {
    format: CUSTOM_FORMAT, version: 1, name, baud, frame, length: len, sync: tels[0]?.slice(0, s) ?? [],
    ...(hit ? { checksum: { algo: hit.algo, start: hit.start, end: hit.end, at: hit.checkAt, ...(hit.width === 2 ? { order: hit.order } : {}) } } : {}),
    fields,
  };
}
