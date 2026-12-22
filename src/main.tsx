import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './index.css';
import { App } from './App';
import { initLanguage, languageNote, t } from './i18n';
import { useLanguage } from './i18n/use';
import './pwa';
import { loadBodeSaved } from './bodeSaved';
import { loadLive } from './io/scopeLive';
import { loadPrefs } from './prefs';
import { loadTheme } from './theme';
import { errText, fail } from './io/core';
import { adapter } from './io/adapter';
import { Catch } from './ui';

// A render error would otherwise blank the page while the device keeps running (generator on).
const crashed = (error: Error) => (
  <div className="flex min-h-dvh items-center justify-center p-4">
    <div className="w-full max-w-lg space-y-3 rounded-lg border border-danger/50 bg-panel p-5 text-sm">
      <h1 className="text-lg font-semibold">{t('The panel crashed')}</h1>
      <p className="text-muted">{t('The device keeps its last settings: a running generator stays on. Reload to reconnect.')}</p>
      <pre className="overflow-auto rounded bg-canvas p-2 font-mono text-xs text-danger">{error.message}</pre>
      <button onClick={() => location.reload()} className="rounded-md border border-accent bg-accent px-3 py-1.5 text-xs font-semibold text-on-accent">{t('Reload')}</button>
    </div>
  </div>
);

// Every text is read while rendering: a new key remounts the tree in the new language (i18n show() only on a real
// change). Device state lives in the store and the link, not in the components, so the connection stays.
function Localized() {
  const language = useLanguage();
  const note = languageNote();
  return (
    <>
      {note && <p className="bg-amber/10 px-3 py-1.5 text-center text-xs text-amber">{note}</p>}
      <App key={language} />
    </>
  );
}

// A COMMANDS.md device: a promise nobody awaited that failed (a parser on an odd reply) is a toast, not a silent
// stop. OpenOSC keeps its behaviour as it was.
addEventListener('unhandledrejection', (e) => { if (adapter) fail(errText(e.reason)); });
loadTheme();
loadPrefs();
loadBodeSaved();
loadLive();
// The first render waits for the saved language up to LANGUAGE_WAIT_MS: no English first, and no remount when the
// file comes in time. A slower one (first visit on a slow link) still switches when it arrives.
const LANGUAGE_WAIT_MS = 500;
void Promise.race([initLanguage(), new Promise((done) => setTimeout(done, LANGUAGE_WAIT_MS))]).then(() =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <Catch fallback={crashed}>
        <Localized />
      </Catch>
    </StrictMode>,
  ));
