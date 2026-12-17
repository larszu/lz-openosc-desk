// The single HTML file (`vite build --mode single`): every language is inside the page. Only loader.ts imports this, and
// only in that build, so no other build carries the files.
import type { Dictionary, Language } from '.';

const files = import.meta.glob<Dictionary>('./lang/*.json', { eager: true, import: 'default' });

export const inlineDictionary = (id: Exclude<Language, 'en'>): Dictionary | null => files[`./lang/${id}.json`] ?? null;
