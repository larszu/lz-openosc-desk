// Desktop packages for macOS, Windows and Linux. Unsigned unless CSC_LINK/CSC_KEY_PASSWORD are set.
// extraMetadata: the packed package.json must not carry "type": "module" (Electron shim trap).
// serialport is for the standalone MCP server (dist-mcp/stdio.mjs) only: the app talks Web Serial, so the
// native module stays out of the package and is never rebuilt for Electron (npmRebuild: false).
module.exports = {
  appId: 'de.zumpelars.openosc-desk',
  productName: 'LZ OpenOSC Desk',
  copyright: `© ${new Date().getFullYear()} Lars Zumpe · based on OpenOSC Panel by Fyfar (MIT)`,
  directories: { output: 'release' },
  // Keep the emitted names, update metadata, and GitHub asset names identical.
  artifactName: '${name}-${version}-${os}-${arch}.${ext}',
  files: ['dist/**/*', 'electron/**/*', 'package.json', 'LICENSE', '!node_modules/serialport/**', '!node_modules/@serialport/**'],
  npmRebuild: false,
  extraMetadata: { type: 'commonjs', main: 'electron/main.cjs' },
  mac: { target: [{ target: 'dmg', arch: ['arm64', 'x64'] }, { target: 'zip', arch: ['arm64', 'x64'] }], category: 'public.app-category.developer-tools' },
  win: { target: [{ target: 'nsis', arch: ['x64'] }, { target: 'portable', arch: ['x64'] }] },
  linux: { target: ['AppImage', 'deb'], category: 'Electronics', maintainer: 'Lars Zumpe' },
  nsis: { oneClick: false, allowToChangeInstallationDirectory: true, artifactName: '${name}-${version}-win-${arch}-setup.${ext}' },
  portable: { artifactName: '${name}-${version}-win-${arch}-portable.${ext}' },
  publish: [{ provider: 'github', owner: 'larszu', repo: 'lz-openosc-desk', releaseType: 'release' }],
};
