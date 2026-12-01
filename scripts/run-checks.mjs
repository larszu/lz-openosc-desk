// Runs every `check:*` script of package.json in parallel, one process each (each has its own store and link;
// they mostly wait on the fake device's real timing). Each script's output is printed whole when it ends;
// the run fails if any does. Run: `npm run check`; one alone: `npm run check:scope`.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';

const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'));

const run = (name) => new Promise((done) => {
  const child = spawn(scripts[name], { shell: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (b) => (out += b));
  child.stderr.on('data', (b) => (out += b));
  child.on('close', (code) => {
    process.stdout.write(code === 0 ? out : `\n✗ ${name} failed (exit ${code}):\n${out}\n`);
    done(code === 0);
  });
});

const results = await Promise.all(Object.keys(scripts).filter((n) => n.startsWith('check:')).map(run));
if (results.includes(false)) process.exit(1);
