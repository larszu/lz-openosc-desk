// Games mode (issue #89), the desktop flows: the Retro-Go release and the library on the Recovery USB
// drive, both through electron/games.cjs. Nothing here talks SCPI: the device is in Recovery (or off)
// while its drive is mounted. The pure rules are in src/games/library.ts.
import type { Asset } from '../firmware/image';
import { sha256Hex } from '../firmware/image';
import type { Model } from '../device';
import { expectedCoreSha, parseShaSums, retroGoImageName, type Entry } from '../games/library';
import type { FwPreset } from '../store';

export type GamesRelease = { tag: string; name: string; published_at: string; html_url: string; assets: Asset[] };
export type DriveEntry = Entry & { dir: boolean };
export type Drive = {
  volume: string;
  games: boolean; // openosc/games exists: Retro-Go ran once, or the app or the user made it
  listing: Record<'cores' | 'roms' | 'bios' | 'saves' | 'controls', DriveEntry[]>;
};
type AddResult = { copied: string[]; refused: { name: string; why: string }[] };
type CopyResult = { dir: string; files: number; bytes: number };

// What electron/preload.cjs exposes; absent in the browser / PWA build.
type GamesBridge = {
  release(): Promise<GamesRelease>;
  download(name: string): Promise<Uint8Array>;
  drive(): Promise<Drive | null>;
  addFiles(kind: 'roms' | 'bios'): Promise<AddResult>;
  installCore(name: string, bytes: Uint8Array): Promise<{ name: string; size: number }>;
  backup(): Promise<CopyResult | null>;
  restore(): Promise<CopyResult | null>;
};
declare global {
  interface Window { openoscGames?: GamesBridge }
}
export const gamesBridge = (): GamesBridge | undefined => globalThis.window?.openoscGames;

let sums: { tag: string; map: Map<string, string> } | null = null; // SHA256SUMS of the release, once

async function shaSums(rel: GamesRelease) {
  if (sums?.tag !== rel.tag) {
    const bytes = await gamesBridge()!.download('SHA256SUMS');
    sums = { tag: rel.tag, map: parseShaSums(new TextDecoder().decode(bytes)) };
  }
  return sums.map;
}

// Downloads `<id>.rgc` of the release, checks it against SHA256SUMS and GitHub's digest, then copies
// it to openosc/games/cores. Throws with the reason; nothing reaches the drive on a mismatch.
export async function installCore(rel: GamesRelease, id: string) {
  const asset = rel.assets.find((a) => a.name === `${id}.rgc`);
  if (!asset) throw new Error(`${rel.tag} has no ${id}.rgc`);
  const want = expectedCoreSha(await shaSums(rel), asset);
  if ('error' in want) throw new Error(want.error);
  const bytes = new Uint8Array(await gamesBridge()!.download(asset.name));
  if ((await sha256Hex(bytes)) !== want.sha) throw new Error(`SHA-256 of ${asset.name} does not match the release`);
  return gamesBridge()!.installCore(asset.name, bytes);
}

// The combined image for `model`, checked against SHA256SUMS and GitHub's digest like a core. A mismatch
// is not thrown but handed on: the firmware dialog shows it as a blocker next to the image's own checks.
export async function downloadImage(rel: GamesRelease, model: Model): Promise<FwPreset> {
  const name = retroGoImageName(model), asset = rel.assets.find((a) => a.name === name);
  if (!asset) throw new Error(`${rel.tag} has no ${name}`);
  const want = expectedCoreSha(await shaSums(rel), asset);
  const bytes = new Uint8Array(await gamesBridge()!.download(name));
  return { name, bytes, sha: { want: 'sha' in want ? want.sha : null, got: await sha256Hex(bytes) }, error: 'error' in want ? want.error : undefined, origin: rel.name };
}
