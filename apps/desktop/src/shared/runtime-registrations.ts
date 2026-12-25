import type { DaemonStatus } from "./daemon-types";

export interface RuntimeRegistration {
  workspaceId: string;
  runtimeIds: string[];
}

// Go serializes nil slices as null. Missing fields on old daemons and malformed
// snapshots are unknown, never a partially counted set of registrations.
export function parseRuntimeRegistrations(raw: unknown): RuntimeRegistration[] | undefined {
  if (raw === null) return [];
  if (!Array.isArray(raw)) return undefined;
  const workspaces = new Map<string, Set<string>>();
  for (const ws of raw) {
    if (typeof ws?.id !== "string" || !ws.id.trim()) return undefined;
    if (ws.runtimes !== null && !Array.isArray(ws.runtimes)) return undefined;
    const ids = workspaces.get(ws.id) ?? new Set<string>();
    for (const id of ws.runtimes ?? []) {
      if (typeof id !== "string" || !id.trim()) return undefined;
      ids.add(id);
    }
    workspaces.set(ws.id, ids);
  }
  return [...workspaces.keys()].sort().map((workspaceId) => ({
    workspaceId,
    runtimeIds: [...workspaces.get(workspaceId)!].sort(),
  }));
}

export function registeredRuntimeCount(status: DaemonStatus): number | undefined {
  if (!status.registrations) return undefined;
  return new Set(status.registrations.flatMap((ws) => ws.runtimeIds)).size;
}

export function connectedRegistrations(status: DaemonStatus) {
  if (status.state !== "running" || !status.centerConnected || !status.daemonId) return;
  return status.registrations;
}
