// Desktop packages for macOS, Windows and Linux. Signiert wird ueber scripts/signierung.cjs
// (lz-lizenz/docs/signierung.md): ohne Secrets ad hoc, mit Developer-ID-Secrets richtig
// samt Hardened Runtime, Entitlements und Notarisierung.
// extraMetadata: the packed package.json must not carry "type": "module" (Electron shim trap).
// serialport is for the standalone MCP server (dist-mcp/stdio.mjs) only: the app talks Web Serial, so the
// native module stays out of the package and is never rebuilt for Electron (npmRebuild: false).
const { anwenden } = require('./scripts/signierung.cjs');

const basis = {
  appId: 'de.zumpelars.openosc-desk',
  productName: 'LZ OpenOSC Desk',
  copyright: `© ${new Date().getFullYear()} Lars Zumpe · based on OpenOSC Panel by Fyfar (MIT)`,
  directories: { output: 'release', buildResources: 'build' },
  // Keep the emitted names, update metadata, and GitHub asset names identical.
  artifactName: '${name}-${version}-${os}-${arch}.${ext}',
  files: ['dist/**/*', 'electron/**/*', 'package.json', 'LICENSE', '!node_modules/serialport/**', '!node_modules/@serialport/**'],
  npmRebuild: false,
  extraMetadata: { type: 'commonjs', main: 'electron/main.cjs' },
  mac: { icon: 'build/icon.icns', target: [{ target: 'dmg', arch: ['arm64', 'x64'] }, { target: 'zip', arch: ['arm64', 'x64'] }], category: 'public.app-category.developer-tools' },
  win: { icon: 'build/icon.ico', target: [{ target: 'nsis', arch: ['x64'] }, { target: 'portable', arch: ['x64'] }] },
  linux: { icon: 'build/icon.png', target: ['AppImage', 'deb'], category: 'Electronics', maintainer: 'Lars Zumpe' },
  nsis: { oneClick: false, allowToChangeInstallationDirectory: true, artifactName: '${name}-${version}-win-${arch}-setup.${ext}' },
  portable: { artifactName: '${name}-${version}-win-${arch}-portable.${ext}' },
  publish: [{ provider: 'github', owner: 'larszu', repo: 'lz-openosc-desk', releaseType: 'release' }],
};

module.exports = anwenden(basis, { entitlements: 'build/entitlements.mac.plist' });
