// Self-check for the interface languages (src/i18n). The English text is the key of a language file
// (src/i18n/lang/<id>.json: English text → translation). A text is a t('…') call or an N_('…') mark in a table.
// This FAILS on
//  * a language in LANGUAGES with no file, or a file for a language that is not listed,
//  * a file that is not a flat object of strings, or an entry with an empty translation,
//  * an entry whose {placeholders} differ from its key's (the page would show "{name}" or lose a value),
//  * a t('…', {…}) call whose values do not cover the {placeholders} of its text.
// It only WARNS about the texts a language has no entry for, and about entries whose key is no longer in the source:
// a missing entry shows English, so a new feature never waits for translations. `--missing de` prints what a language lacks.
// Run: `npm run check:i18n`.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { LANGUAGES, languageVersion, setLanguage } from '../src/i18n/index.ts';
import { assert, passed } from './assert.mts';

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? (e.name === 'i18n' ? [] : files(join(dir, e.name))) : /\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts') ? [join(dir, e.name)] : []);

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
const literal = /(?<![\w.$])(?:t|N_)\(\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")/g;
const unquote = (s: string) => s.replace(/\\(['"\\])/g, '$1').replace(/\\n/g, '\n');

const keys = new Set<string>();
for (const file of files('src')) {
  const source = readFileSync(file, 'utf8');
  for (const m of source.matchAll(literal)) {
    const text = unquote(m[1] ?? m[2]);
    keys.add(text);
    // A t() text with {placeholders} must be given values; when they are written inline, all of them must be there.
    if (!m[0].startsWith('t(')) continue;
    const tail = source.slice(m.index! + m[0].length, m.index! + m[0].length + 400);
    const names = placeholders(text);
    if (names.length) {
      const viaRich = /rich\(\s*$/.test(source.slice(0, m.index)) && /^\s*\)\s*,/.test(tail); // rich(t('…'), {slots}) in App.tsx
      assert.ok(/^\s*,/.test(tail) || viaRich, `${file}: t('${text}') has placeholders but gets no values`);
      const open = /^\s*,\s*\{/.exec(tail);
      if (open) {
        let depth = 1, end = open[0].length;
        for (; end < tail.length && depth; end++) depth += tail[end] === '{' ? 1 : tail[end] === '}' ? -1 : 0;
        const inline = tail.slice(open[0].length, end - 1);
        for (const name of names) assert.ok(new RegExp(`(?:^|[,{\\s])${name}\\s*(?::|,|$)`).test(inline), `${file}: t('${text}') gets no value for {${name}}`);
      }
    }
  }
}

const dir = 'src/i18n/lang';
const onDisk = readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, '')).sort();
assert.deepEqual(onDisk, LANGUAGES.filter((l) => l.id !== 'en').map((l) => l.id).sort(), 'src/i18n/lang/*.json and LANGUAGES list different languages');

const wantMissing = process.argv[process.argv.indexOf('--missing') + 1];
for (const language of onDisk) {
  const dictionary = JSON.parse(readFileSync(join(dir, `${language}.json`), 'utf8')) as Record<string, unknown>;
  assert.ok(dictionary && typeof dictionary === 'object' && !Array.isArray(dictionary), `${language}: not an object`);
  const stale: string[] = [];
  for (const [key, translation] of Object.entries(dictionary)) {
    assert.equal(typeof translation, 'string', `${language}: "${key}" is not a string`);
    assert.ok((translation as string).trim() !== '', `${language}: "${key}" has no translation`);
    assert.deepEqual(placeholders(translation as string), placeholders(key), `${language}: "${key}" uses other placeholders`);
    if (!keys.has(key)) stale.push(key); // a text shown from a table counts only when marked N_()
  }
  const missing = [...keys].filter((k) => !(k in dictionary));
  console.log(`i18n ${language}: ${keys.size - missing.length} of ${keys.size} texts translated${stale.length ? `, ${stale.length} entries no longer in the source` : ''}`);
  if (stale.length) console.warn(`  warning: stale in ${language}.json:\n    ${stale.slice(0, 20).join('\n    ')}${stale.length > 20 ? '\n    …' : ''}`);
  if (wantMissing === language) console.log(JSON.stringify(Object.fromEntries(missing.map((k) => [k, ''])), null, 2));
}
// A language change remounts the whole page (main.tsx): picking the language already shown must not.
const before = languageVersion();
setLanguage('en');
await Promise.resolve();
assert.equal(languageVersion(), before, 'picking the shown language (English) remounted the page');

passed('i18n');
