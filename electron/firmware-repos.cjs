// The firmware channels (issue #106) and the one GitHub repo each may list, the Retro-Go build sources
// (issue #89), and the download allowlist built from both. The renderer sends a channel or source key
// only, never a repo, so a compromised page cannot point the updater at another repo; a URL it passes
// (fw:download) must still name one of these repos. Its own file so scripts/check-logic.mts can test the
// allowlist without Electron.
const REPOS = Object.freeze({ official: 'bve/OpenOSC', lz: 'larszu/OpenOSC' });
// Retro-Go builds: bve's, and the user's fork (tags lz-openosc-v<version>-retrogo-v<version>).
const RETROGO_REPOS = Object.freeze({ official: 'bve/OpenOSC-RetroGo', lz: 'larszu/OpenOSC-RetroGo' });

// Object.hasOwn, not `in`: 'constructor' or '__proto__' must not resolve to anything.
function keyed(map, key, what) {
  if (typeof key !== 'string' || !Object.hasOwn(map, key)) throw new Error(`unknown ${what}: ${String(key)}`);
  return map[key];
}
const repoOf = (channel) => keyed(REPOS, channel, 'firmware channel');
const retroGoRepoOf = (source) => keyed(RETROGO_REPOS, source, 'Retro-Go source');

// Release assets live on github.com and redirect to GitHub's object stores (whose signed paths name no
// repo). On api.github.com and github.com the path must belong to an allowed repo.
const STORES = new Set(['objects.githubusercontent.com', 'release-assets.githubusercontent.com']);
const APP_REPO = 'larszu/lz-openosc-desk'; // the desktop app's own releases (electron/updates.cjs)
const ALLOWED = [APP_REPO, ...Object.values(REPOS), ...Object.values(RETROGO_REPOS)].map((r) => r.toLowerCase());

function allowedUrl(url) {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
  if (STORES.has(u.hostname)) return true;
  const path = u.pathname.toLowerCase();
  if (u.hostname === 'api.github.com') return ALLOWED.some((r) => path.startsWith(`/repos/${r}/`));
  if (u.hostname === 'github.com') return ALLOWED.some((r) => path.startsWith(`/${r}/releases/`));
  return false;
}

module.exports = { APP_REPO, REPOS, RETROGO_REPOS, repoOf, retroGoRepoOf, allowedUrl };
