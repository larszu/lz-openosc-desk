// Shared by Scope and Bode: the Export menu (one row per format: an icon, a bold label, a hint) and the CSV file picker.
import { ChevronDown, Download, type LucideIcon } from 'lucide-react';
import type { RefObject } from 'react';
import { t } from '../i18n';
import { Menu, MenuItem } from '../ui';

export type ExportItem<F extends string> = { fmt: F; Icon: LucideIcon; label: string; hint: string };

// An icon, a bold label and a hint under it: one row of the Export and History menus.
export function ItemText({ Icon, label, hint }: { Icon: LucideIcon; label: string; hint?: string }) {
  return (
    <>
      <Icon size={15} className="shrink-0 text-muted" />
      <span className="flex flex-col">
        <span className="font-semibold">{label}</span>
        {hint && <span className="text-[11px] text-muted">{hint}</span>}
      </span>
    </>
  );
}

// A hidden CSV file picker (click `input` to open it): hands the picked file over and clears the field, so the same
// file can be picked again.
export function CsvInput({ input, onFile }: { input: RefObject<HTMLInputElement | null>; onFile: (f: File) => void }) {
  return <input ref={input} type="file" accept=".csv,text/csv" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onFile(f); }} />;
}

export function ExportMenu<F extends string>({ id, title, items, onExport, disabled, wide }: {
  id: string; title: string; items: ExportItem<F>[]; onExport: (fmt: F) => void; disabled?: boolean; wide?: boolean;
}) {
  return (
    <Menu id={id} title={title} className="w-64 text-xs" disabled={disabled} btnClass={wide ? 'w-full' : undefined}
      trigger={<><Download size={13} /> <span className="@max-6xl/bar:sr-only">{t('Export')}</span> <ChevronDown size={12} className="@max-6xl/bar:hidden" /></>}>
      {items.map(({ fmt, Icon, label, hint }) => (
        <MenuItem key={fmt} onClick={() => onExport(fmt)}>
          <ItemText Icon={Icon} label={label} hint={hint} />
        </MenuItem>
      ))}
    </Menu>
  );
}
