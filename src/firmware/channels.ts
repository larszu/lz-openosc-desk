// Firmware channels (issue #106), the pure part. Official: bve/OpenOSC releases, the stable one first.
// LZ: larszu/OpenOSC pre-releases tagged lz-v<version>-<sha7>, builds of bve main plus the lz branch's
// patches, none of them tested on hardware. The repos themselves are in electron/firmware-repos.cjs:
// the renderer only ever names a channel.
import { versionAtLeast, type Model } from '../caps';
import { defaultRelease, namedAsset, type Release } from './image';

export type FirmwareChannel = 'official' | 'lz';
export const CHANNELS: readonly FirmwareChannel[] = ['official', 'lz']; // = the keys of electron/firmware-repos.cjs
export const LZ_NOTE = 'fork build, not tested on hardware';
// Keyless update (MMEM:UPL + SYST:REC:INST, bve/OpenOSC PR #148) is upstream: official releases carry it
// from 0.22.8 on, every LZ build too. A release with it brings the Recovery that installs keylessly.
export const KEYLESS_SINCE = '0.22.8';
export function keylessRelease(channel: FirmwareChannel, tag: string): boolean {
  if (channel === 'lz') return parseLzTag(tag) !== null;
  return /^v\d+\.\d+\.\d+$/.test(tag) && versionAtLeast(tag.slice(1), KEYLESS_SINCE);
}

// The LZ repo also mirrors bve's plain v-tags; those are official builds and stay out of the LZ list.
const LZ_TAG = /^lz-v(\d+\.\d+\.\d+)-([0-9a-f]{7})$/;
export function parseLzTag(tag: string): { version: string; sha7: string } | null {
  const m = LZ_TAG.exec(tag);
  return m ? { version: m[1], sha7: m[2] } : null;
}

const newestFirst = (a: Release, b: Release) => b.published_at.localeCompare(a.published_at); // ISO 8601 UTC

// What the picker lists for a channel. LZ entries get a label of their own (the name a release was
// given could leave the warning out) and are always pre-releases, whatever GitHub says.
export function channelReleases(channel: FirmwareChannel, releases: Release[]): Release[] {
  if (channel === 'official') return [...releases].sort(newestFirst);
  return releases.flatMap((r) => {
    const lz = parseLzTag(r.tag);
    return lz ? [{ ...r, name: `OpenOSC ${lz.version} LZ ${lz.sha7} (${LZ_NOTE})`, prerelease: true }] : [];
  }).sort(newestFirst);
}

// Official: the stable release, never a pre-release. LZ has nothing but pre-releases: the newest.
export function defaultFor(channel: FirmwareChannel, list: Release[]): Release | null {
  const shown = channelReleases(channel, list);
  return channel === 'official' ? defaultRelease(shown) : shown[0] ?? null;
}

// The Recovery container of a release, named only: the app never downloads, copies or renames a .ZTK.
export const recoveryAsset = (release: Pick<Release, 'assets'>, model: Model) => namedAsset(release, 'Recovery', model, 'ZTK');

// ---------------------------------------------------------------- remembered per viewer
// Storage can be blocked: then the choice lasts until the dialog closes, and Official is the default.
export const CHANNEL_KEY = 'lz-openosc-desk.firmware-channel';
const INSTALL_KEY = 'lz-openosc-desk.firmware-installs';

export function loadChannel(): FirmwareChannel {
  try { return localStorage.getItem(CHANNEL_KEY) === 'lz' ? 'lz' : 'official'; } catch { return 'official'; }
}
export function saveChannel(channel: FirmwareChannel) {
  try { localStorage.setItem(CHANNEL_KEY, channel); } catch { /* not remembered */ }
}

// What this app installed on a device. An LZ build reports the same *IDN? version as the official one
// (both read the VERSION file), so only this record tells the two apart.
type InstallRecord = { serial: string; version: string; channel: FirmwareChannel; tag: string; sha7: string | null };

export function installRecord(channel: FirmwareChannel, tag: string, serial: string, version: string): InstallRecord {
  return { serial, version, channel, tag, sha7: channel === 'lz' ? parseLzTag(tag)?.sha7 ?? null : null };
}

const isRecord = (r: unknown): r is InstallRecord => {
  const o = r as Partial<InstallRecord> | null;
  return !!o && typeof o.serial === 'string' && typeof o.version === 'string' && (o.channel === 'official' || o.channel === 'lz') && typeof o.tag === 'string';
};

function loadInstalls(): Record<string, InstallRecord> {
  try { return JSON.parse(localStorage.getItem(INSTALL_KEY) ?? '{}') ?? {}; } catch { return {}; }
}
export function loadInstall(serial: string): InstallRecord | null {
  const r = loadInstalls()[serial];
  return isRecord(r) ? r : null;
}
// null forgets the device (a local file went on it: its build is unknown again).
export function saveInstall(serial: string, record: InstallRecord | null) {
  const all = loadInstalls();
  if (record) all[serial] = record; else delete all[serial];
  try { localStorage.setItem(INSTALL_KEY, JSON.stringify(all)); } catch { /* not remembered */ }
}

// 'LZ <sha7>' when the device is the one this app put an LZ build on and still reports that version;
// 'Official' when a remembered official install matches. Without a matching record the *IDN? version
// alone cannot tell the channels apart (an LZ build reports bve's version, and the LZ Recovery path
// installs the first LZ .OSC by hand, past this app): a version both channels published is
// 'Official or LZ', one only bve published 'Official', one only an LZ build has 'LZ'; else null.
export function installedBuild(record: InstallRecord | null, idn: { serial: string; fw: string } | null, official: Release[] = [], lz: Release[] = []): string | null {
  if (!idn?.fw) return null;
  if (record && record.serial === idn.serial && record.version === idn.fw) return record.channel === 'lz' ? `LZ ${record.sha7 ?? '?'}` : 'Official';
  const inOfficial = official.some((r) => r.tag.replace(/^v/, '') === idn.fw);
  const inLz = lz.some((r) => parseLzTag(r.tag)?.version === idn.fw);
  return inOfficial && inLz ? 'Official or LZ' : inOfficial ? 'Official' : inLz ? 'LZ' : null;
}
