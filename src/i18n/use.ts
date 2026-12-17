import { useSyncExternalStore } from 'react';
import { languageVersion, subscribeLanguage } from '.';

// Changes whenever the language or its texts change: a key that remounts the tree in the new language.
export const useLanguage = () => useSyncExternalStore(subscribeLanguage, languageVersion);
