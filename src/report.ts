// One self-contained HTML measurement report (#81), printable to PDF: the screenshot, the instrument's
// settings, the measurement table and the DMM log statistics, with date, serial and firmware. Pure:
// the views gather the inputs, this writes the page. No protocol content.

type ReportInput = {
  title: string;
  date: Date;
  device: { model: string; serial: string; fw: string } | null;
  image: string | null; // a data: URL of the plot
  settings: [label: string, value: string][];
  meas: { head: string[]; rows: string[][] } | null; // head: Measurement, CH1, CH2
  dmm: [label: string, value: string][] | null;
};

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const table = (head: string[] | null, rows: string[][]) =>
  `<table>${head ? `<thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>` : ''}<tbody>${rows.map((r) => `<tr>${r.map((c, i) => `<${i ? 'td class="n"' : 'th scope="row"'}>${esc(c)}</${i ? 'td' : 'th'}>`).join('')}</tr>`).join('')}</tbody></table>`;

export function buildReport(r: ReportInput): string {
  const dev = r.device ? [['Instrument', r.device.model], ['Serial', r.device.serial], ['Firmware', r.device.fw]] : [];
  const meta = [['Date', r.date.toISOString().replace('T', ' ').slice(0, 19) + ' UTC'], ...dev];
  const img = r.image && /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(r.image) ? `<img alt="Screenshot" src="${r.image}">` : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(r.title)}</title>
<style>
body{font:14px/1.45 system-ui,sans-serif;margin:2rem auto;max-width:56rem;color:black;padding:0 1rem}
h1{font-size:1.4rem;margin:0 0 .25rem}h2{font-size:1.05rem;margin:1.6rem 0 .4rem;border-bottom:1px solid lightgray}
table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}th,td{padding:.2rem .6rem;border-bottom:1px solid whitesmoke;text-align:left}
th[scope=row]{font-weight:500;color:dimgray;width:14rem}td.n{font-family:ui-monospace,monospace;text-align:right}img{max-width:100%;border:1px solid lightgray}
@media print{body{margin:0}h2{break-after:avoid}table,img{break-inside:avoid}}
</style></head><body>
<h1>${esc(r.title)}</h1>
${table(null, meta)}
${img ? `<h2>Screenshot</h2>${img}` : ''}
${r.settings.length ? `<h2>Settings</h2>${table(null, r.settings.map(([a, b]) => [a, b]))}` : ''}
${r.meas ? `<h2>Measurements</h2>${table(r.meas.head, r.meas.rows)}` : ''}
${r.dmm ? `<h2>Multimeter statistics</h2>${table(null, r.dmm.map(([a, b]) => [a, b]))}` : ''}
</body></html>
`;
}
