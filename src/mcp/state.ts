// What the app shows about agent access (views/AgentPanel.tsx): whether a client called lately, the
// lock that makes every agent write fail, and a log of every call. Its own store: agent bookkeeping
// never re-renders the instrument views, and src/store.ts stays the device mirror.
import { create } from 'zustand';

export type AgentLogEntry = { at: number; tool: string; args: unknown; sent: string[]; result?: unknown; error?: string };
export type McpInfo = { port: number; token: string; url: string } | { error: string };

export const LOG_MAX = 500;
// The header badge shows "Agent connected" this long after the last call.
export const SEEN_MS = 60_000;

type AgentState = {
  available: boolean; // running in the desktop app (the preload exposed window.openoscMcp)
  info: McpInfo | null;
  open: boolean; // the Agent access panel
  clientSeen: boolean;
  lastCallAt: number;
  locked: boolean;
  log: AgentLogEntry[];
};

export const useAgent = create<AgentState>(() => ({
  available: false, info: null, open: false, clientSeen: false, lastCallAt: 0, locked: false, log: [],
}));

// Newest first, at most LOG_MAX: a long dmm_log session must not grow the table without end.
export const withEntry = (log: AgentLogEntry[], e: AgentLogEntry) => [e, ...log].slice(0, LOG_MAX);

export function logCall(e: AgentLogEntry) {
  useAgent.setState((s) => ({ log: withEntry(s.log, e), clientSeen: true, lastCallAt: e.at }));
}

export const agentActive = (lastCallAt: number, now: number) => lastCallAt > 0 && now - lastCallAt < SEEN_MS;
