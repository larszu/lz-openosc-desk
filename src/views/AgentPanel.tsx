// Agent access (MCP, issue #91): where an agent connects, the lock that makes its writes fail, and a live
// log of every call it made. Opened from the header's ⋮ menu; the badge shows while an agent is active.
import { clsx } from 'clsx';
import { Bot, Copy, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { CATALOG, needsDevice } from '../mcp/tools';
import { useDev } from '../store';
import { agentActive, useAgent, type AgentLogEntry } from '../mcp/state';
import { Btn, Toggle } from '../ui';

// Re-renders every few seconds, so "connected" goes away on its own once the agent is quiet.
function useNow(ms: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

export function AgentBadge() {
  const last = useAgent((s) => s.lastCallAt);
  const locked = useAgent((s) => s.locked);
  const now = useNow(5000);
  if (!agentActive(last, now)) return null;
  return (
    <button onClick={() => useAgent.setState({ open: true })} className={clsx('flex items-center gap-1.5 rounded border px-2 py-0.5 text-xs font-medium', locked ? 'border-amber/50 text-amber' : 'border-accent/50 text-accent')} title="An agent called a tool in the last minute (MCP)">
      <Bot size={13} /> Agent connected{locked ? ' · writes blocked' : ''}
    </button>
  );
}

function Copyable({ label, value, secret }: { label: string; value: string; secret?: boolean }) {
  const [shown, setShown] = useState(!secret);
  return (
    <div className="space-y-1">
      <div className="text-[11px] uppercase tracking-wide text-muted">{label}</div>
      <div className="flex items-center gap-1">
        <code className="min-w-0 flex-1 truncate rounded border border-border bg-canvas px-2 py-1 font-mono text-[11px]" title={shown ? value : undefined}>{shown ? value : '•'.repeat(24)}</code>
        {secret && <Btn onClick={() => setShown(!shown)} title={shown ? 'Hide' : 'Show'}>{shown ? 'Hide' : 'Show'}</Btn>}
        <Btn onClick={() => void navigator.clipboard.writeText(value)} title={`Copy ${label.toLowerCase()}`}><Copy size={13} /></Btn>
      </div>
    </div>
  );
}

function LogRow({ e }: { e: AgentLogEntry }) {
  return (
    <li className="space-y-0.5 border-b border-border px-3 py-1.5 text-[11px]">
      <div className="flex items-center gap-2">
        <span className="font-mono text-muted">{new Date(e.at).toLocaleTimeString()}</span>
        <span className={clsx('font-semibold', e.error ? 'text-danger' : 'text-fg')}>{e.tool}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-muted" title={JSON.stringify(e.args)}>{JSON.stringify(e.args)}</span>
      </div>
      {e.sent.length > 0 && <div className="truncate font-mono text-accent" title={e.sent.join('\n')}>&gt; {e.sent.join('; ')}</div>}
      <div className={clsx('truncate font-mono', e.error ? 'text-danger' : 'text-muted')} title={e.error ?? String(e.result ?? '')}>{e.error ?? String(e.result ?? '')}</div>
    </li>
  );
}

export function AgentPanel() {
  const { info, locked, log, clientSeen } = useAgent();
  const connected = useDev((s) => s.link === 'connected');
  const cmd = info && 'url' in info ? `claude mcp add --transport http lz-openosc-desk ${info.url} --header "Authorization: Bearer ${info.token}"` : '';
  return (
    <aside aria-label="Agent access" className="flex w-[24rem] shrink-0 flex-col overflow-hidden border-l border-border bg-panel max-md:hidden">
      <div className="flex items-center gap-2 border-b border-border px-3 py-2 text-sm font-semibold">
        <Bot size={15} className="text-accent" />
        <span className="flex-1">Agent access (MCP)</span>
        <button aria-label="Close agent access" onClick={() => useAgent.setState({ open: false })} className="text-muted hover:text-fg"><X size={15} /></button>
      </div>
      <div className="space-y-3 border-b border-border p-3">
        {!info && <p className="text-xs text-muted">Starting the MCP server…</p>}
        {info && 'error' in info && <p className="text-xs text-danger">{info.error}</p>}
        {info && 'url' in info && (
          <>
            <Copyable label="URL (this computer only)" value={info.url} />
            <Copyable label="Token" value={info.token} secret />
            <Copyable label="Claude Code" value={cmd} secret />
          </>
        )}
        {!connected && (
          <p className="text-[11px] text-muted">
            No device: these tools work now ({CATALOG.filter((t) => !needsDevice(t.name)).map((t) => t.name).join(', ')}); the others ({CATALOG.filter((t) => needsDevice(t.name)).length}) fail until a meter is connected.
          </p>
        )}
        <Toggle on={locked} onChange={(v) => useAgent.setState({ locked: v })} label="Block agent writes" />
        <p className="text-[11px] text-muted">
          Agents use the same connection as this window. Reads always work; settings, keys, the generator and raw writes fail while blocked.
          The generator output and the MODE key also need the agent's explicit confirm.
        </p>
      </div>
      <div className="flex items-center justify-between px-3 py-1.5 text-[11px] uppercase tracking-wide text-muted">
        <span>Calls{clientSeen ? '' : ' · none yet'}</span>
        {log.length > 0 && <button onClick={() => useAgent.setState({ log: [] })} className="normal-case hover:text-fg">Clear</button>}
      </div>
      <ul className="min-h-0 flex-1 overflow-auto">
        {log.map((e, i) => <LogRow key={`${e.at}-${e.tool}-${log.length - i}`} e={e} />)}
      </ul>
    </aside>
  );
}
