import type { AgentRuntime } from "@multica/core/types";
import type { DaemonStatus, LocalRuntimeProbe, RuntimeProbeSource } from "../../../shared/daemon-types";
import { connectedRegistrations, type RuntimeRegistration } from "../../../shared/runtime-registrations";

type CenterRuntime = Pick<AgentRuntime, "id" | "workspace_id" | "daemon_id" | "provider" | "status">;

// Center can retain old runtimes for the same daemon. Only join current IDs,
// and never return a partial count while waiting for Center to catch up.
function matchRegistrations(
  daemonId: string,
  { workspaceId, runtimeIds }: RuntimeRegistration,
  rows: CenterRuntime[],
) {
  const remaining = new Set(runtimeIds);
  const matched: CenterRuntime[] = [];
  for (const row of rows) {
    if (row.workspace_id === workspaceId && row.daemon_id === daemonId && remaining.delete(row.id)) {
      matched.push(row);
    }
  }
  return remaining.size ? undefined : matched;
}

export function workspaceOnlineCount(
  status: DaemonStatus,
  workspaceId: string,
  rows: CenterRuntime[] | undefined,
) {
  const ws = connectedRegistrations(status)?.find((entry) => entry.workspaceId === workspaceId);
  if (!ws || !status.daemonId || !rows) return undefined;
  return matchRegistrations(status.daemonId, ws, rows)?.filter((r) => r.status === "online").length;
}

export function runtimeStatusSignal(status: DaemonStatus) {
  return JSON.stringify([
    status.state, status.daemonId, status.centerConnected, status.registrations,
    [...(status.agents ?? [])].sort(),
  ]);
}

export function summarizeRegistrations(
  { daemonId, registrations }: Extract<RuntimeProbeSource, { probeResult: "registered" }>,
  rows: Map<string, CenterRuntime[]>,
): LocalRuntimeProbe {
  const providers = new Map<string, number>();
  const seen = new Set<string>();
  let onlineCount = 0;
  for (const ws of registrations) {
    const matched = matchRegistrations(daemonId, ws, rows.get(ws.workspaceId) ?? []);
    if (!matched) return { probeResult: "error" };
    for (const row of matched) {
      const provider = row.provider.trim().toLowerCase();
      if (seen.has(row.id) || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(provider)) {
        return { probeResult: "error" };
      }
      seen.add(row.id);
      providers.set(provider, (providers.get(provider) ?? 0) + 1);
      if (row.status === "online") onlineCount++;
    }
  }
  if (providers.size > 32 || seen.size > 1000) return { probeResult: "error" };
  return {
    probeResult: "success",
    runtimeCount: seen.size,
    providerSummary: Object.fromEntries(providers),
    onlineCount,
    offlineCount: seen.size - onlineCount,
  };
}
