// Validates the real --publish never outputs in both manual and tag CI runs.
const { readFileSync, readdirSync, statSync } = require('node:fs');
const { join } = require('node:path');
const platform = process.argv[2];
const directory = process.argv[3];
const { name, version } = JSON.parse(readFileSync('package.json', 'utf8'));
const prefix = `${name}-${version}`;
const required = {
  macOS: ['mac-arm64.dmg', 'mac-x64.dmg', 'mac-arm64.zip', 'mac-x64.zip'],
  Windows: ['win-x64-setup.exe', 'win-x64-portable.exe'],
  Linux: ['linux-x86_64.AppImage', 'linux-amd64.deb'],
}[platform];
if (!required || !directory) throw new Error('Usage: check-desktop-release.cjs <macOS|Windows|Linux> <directory>');
const names = readdirSync(directory).filter(name => /\.(dmg|zip|exe|deb|AppImage|blockmap)$|^latest.*\.yml$/.test(name));
for (const name of names) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*[a-zA-Z0-9]$/.test(name)) {
    throw new Error(`Invalid GitHub release asset name: ${name}`);
  }
  const stat = statSync(join(directory, name));
  if (!stat.isFile() || !stat.size) throw new Error(`Invalid release asset: ${name}`);
}
for (const suffix of required) {
  if (!names.includes(`${prefix}-${suffix}`)) throw new Error(`Missing release asset: ${prefix}-${suffix}`);
}
console.log(`${platform}: ${names.sort().join(', ')}`);
