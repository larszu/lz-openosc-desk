// Interface languages. The source text is English and doubles as the key: t('Connect') returns the English
// text unless the chosen language has an entry for it, so a missing translation shows English, never a blank.
// {name} in a text is replaced from `values`. A language is one JSON file in ./lang (English text → translation)
// plus one entry in LANGUAGES. Only the chosen file is loaded (./loader.ts); the page shows English until it is there.
import { loadDictionary } from './loader';

export type Dictionary = Readonly<Record<string, string>>;

export const LANGUAGES = [
  { id: 'en', name: 'English' },
  { id: 'de', name: 'Deutsch' },
  { id: 'es', name: 'Español' },
  { id: 'fr', name: 'Français' },
  { id: 'it', name: 'Italiano' },
  { id: 'ru', name: 'Русский' },
  { id: 'uk', name: 'Українська' },
  { id: 'zh-CN', name: '简体中文' },
] as const;
export type Language = (typeof LANGUAGES)[number]['id'];

// Said in the language itself, because it is shown when that language's file could not be loaded.
const OFFLINE_NOTE: Record<Exclude<Language, 'en'>, string> = {
  de: 'Die Sprachdatei muss einmal aus dem Internet geladen werden (danach geht es auch offline). Bis dahin ist die Oberfläche englisch.',
  es: 'El archivo de idioma debe descargarse una vez de Internet (después funciona también sin conexión). Hasta entonces, la interfaz está en inglés.',
  fr: 'Le fichier de langue doit être téléchargé une fois depuis Internet (ensuite, il fonctionne aussi hors ligne). D’ici là, l’interface reste en anglais.',
  it: 'Il file della lingua va scaricato una volta da Internet (poi funziona anche offline). Fino ad allora l’interfaccia è in inglese.',
  ru: 'Языковой файл нужно один раз загрузить из интернета (потом он работает и без сети). До тех пор интерфейс на английском.',
  uk: 'Мовний файл потрібно один раз завантажити з інтернету (потім він працює й без мережі). До того часу інтерфейс англійською.',
  'zh-CN': '语言文件需要从互联网下载一次（之后离线也可使用）。在此之前界面显示为英文。',
};

const KEY = 'openosc-panel.language';
const known = (id: unknown): id is Language => LANGUAGES.some((l) => l.id === id);

function saved(): Language | null {
  try {
    const id = localStorage.getItem(KEY);
    return known(id) ? id : null;
  } catch { return null; } // storage blocked: the choice lasts until the page is reloaded
}

// The first browser language this build has, by its primary subtag ('de-AT' → 'de', 'zh-TW' → 'zh-CN'), else English.
function fromBrowser(): Language {
  for (const tag of typeof navigator === 'undefined' ? [] : navigator.languages ?? []) {
    const base = LANGUAGES.find((l) => l.id.split('-')[0].toLowerCase() === tag.split('-')[0].toLowerCase());
    if (base) return base.id;
  }
  return 'en';
}

const NONE: Dictionary = {};
let current: Language = 'en';
let wanted: Language = 'en'; // what the user chose; `current` follows once its file is loaded
let shownWanted: Language = 'en'; // `wanted` as the page last rendered it (the menu's tick)
let dictionary = NONE;
let offline = false; // the wanted language's file could not be loaded (no network and not cached yet)
let version = 0;
const listeners = new Set<() => void>();

// A change remounts the whole page (main.tsx), losing open menus and typed text: only when something shown differs.
function show(lang: Language, dict: Dictionary, isOffline: boolean) {
  const same = lang === current && dict === dictionary && isOffline === offline && wanted === shownWanted;
  current = lang; dictionary = dict; offline = isOffline; shownWanted = wanted;
  if (same) return;
  version++;
  listeners.forEach((l) => l());
}

export const language = () => wanted;
export const languageNote = () => (offline && wanted !== 'en' ? OFFLINE_NOTE[wanted] : null);

async function apply(id: Language) {
  wanted = id;
  if (typeof document !== 'undefined') document.documentElement.lang = id;
  if (id === 'en') return show('en', NONE, false);
  const dict = await loadDictionary(id);
  if (wanted !== id) return; // another pick came in while this one loaded
  show(dict ? id : 'en', dict ?? NONE, !dict);
}

// The globe button: remembered, and from then on it wins over the module's language.
export function setLanguage(id: Language) {
  try { localStorage.setItem(KEY, id); } catch { /* see saved() */ }
  void apply(id);
}

// Start-up: the saved pick, else the module's language when this page is served by the Wireless Module, else the browser's.
export async function initLanguage() {
  const own = saved();
  if (own) return apply(own);
  await apply(fromBrowser());
  const module = await moduleLanguage();
  if (module && !saved()) await apply(module);
}

// The Wireless Module serves this page under /panel and knows its own language (GET /language.json → {"language":"de"}).
// Anywhere else, or when the module doesn't answer, there is none.
async function moduleLanguage(): Promise<Language | null> {
  if (typeof location === 'undefined' || !/^https?:$/.test(location.protocol) || !location.pathname.startsWith('/panel')) return null;
  try {
    const res = await fetch('/language.json', { cache: 'no-store' });
    const id: unknown = res.ok ? ((await res.json()) as { language?: unknown }).language : null;
    return known(id) ? id : null;
  } catch { return null; }
}

// For the React hook (use.ts): this file stays free of React, as the core modules that import it must be.
export const subscribeLanguage = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const languageVersion = () => version;

export function t(text: string, values?: Readonly<Record<string, string | number>>): string {
  const out = (current === 'en' ? undefined : dictionary[text]) || text;
  return values ? out.replace(/\{(\w+)\}/g, (hit, name: string) => (name in values ? String(values[name]) : hit)) : out;
}

// Marks a text in a table (`{ label: N_('Burst') }`) so scripts/check-i18n.mts lists it for translators: the table is
// read while the module loads, before a language is, so the text is translated where it is shown: t(item.label).
export const N_ = (text: string) => text;
