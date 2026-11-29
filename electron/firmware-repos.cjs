// The firmware channels (issue #106) and the one GitHub repo each may list. The renderer sends a channel
// key only, never a repo or URL, so a compromised page cannot point the updater at another repo.
// Its own file so scripts/check-logic.mts can test the allowlist without Electron.
const REPOS = Object.freeze({ official: 'bve/OpenOSC', lz: 'larszu/OpenOSC' });

// Object.hasOwn, not `in`: 'constructor' or '__proto__' must not resolve to anything.
function repoOf(channel) {
  if (typeof channel !== 'string' || !Object.hasOwn(REPOS, channel)) throw new Error(`unknown firmware channel: ${String(channel)}`);
  return REPOS[channel];
}

module.exports = { REPOS, repoOf };
