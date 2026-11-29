// The byte captures in examples/, bundled so they open without a device or a file dialog. Each is an
// lz-openosc-bytes v1 file; the panel opens one through openCapture like a file someone picked.
const files = import.meta.glob<string>('../examples/*.json', { query: '?raw', import: 'default', eager: true });

export const EXAMPLES: readonly { name: string; text: string }[] = Object.entries(files)
  .map(([path, text]) => ({ name: path.split('/').pop()!, text }))
  .sort((a, b) => a.name.localeCompare(b.name));
