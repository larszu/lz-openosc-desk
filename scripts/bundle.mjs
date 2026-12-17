// After `vite build --mode bundle`: gzip the page for the Wireless Module and enforce its flash budget.
// The firmware embeds dist/bundle/openosc-panel.html.gz and serves it at /panel/ with Content-Encoding: gzip
// (OpenOSC src/esp32c3/main/portal.cpp). LIMIT is the firmware build's PANEL_SIZE_LIMIT (scripts/build_firmware.py,
// 256 KiB since f6b3a3b, bve#607): its build downloads our latest release and refuses a bigger bundle. Builds of
// older firmware tags still stop at 218,000 B.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const LIMIT = 256 * 1024;
const page = 'dist/bundle/openosc-panel.html';

const gz = gzipSync(readFileSync(page), { level: 9 });
writeFileSync(`${page}.gz`, gz);
rmSync(page);
if (gz.length > LIMIT) {
  console.error(`openosc-panel.html.gz is ${gz.length} B, over the module's ${LIMIT} B budget`);
  process.exit(1);
}
console.log(`openosc-panel.html.gz ${gz.length} B (budget ${LIMIT} B)`);
