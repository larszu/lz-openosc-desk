import type { ReactNode } from 'react';

// The scrolling shell of the per-device state tables (VISCA, Pelco): bordered box, sticky header.
export function StateTable({ heads, children }: { heads: string[]; children: ReactNode }) {
  return (
    <div className="max-h-[360px] overflow-auto rounded-md border border-border">
      <table className="w-full text-left text-xs">
        <thead className="sticky top-0 bg-surface text-muted">
          <tr>{heads.map((h) => <th key={h} className="px-2 py-1 font-medium">{h}</th>)}</tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
