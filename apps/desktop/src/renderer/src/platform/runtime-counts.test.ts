// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { DaemonStatus } from "../../../shared/daemon-types";
import {
  connectedRegistrations,
  parseRuntimeRegistrations,
  registeredRuntimeCount,
} from "../../../shared/runtime-registrations";
import { runtimeStatusSignal, summarizeRegistrations, workspaceOnlineCount } from "./runtime-counts";

function status(ids: string[], centerConnected = true): DaemonStatus {
  return {
    state: "running",
    agents: ["amp", "codex"],
    daemonId: "local",
    centerConnected,
    registrations: parseRuntimeRegistrations([{ id: "w", runtimes: ids }]),
  };
}
const codex = {
  id: "c", workspace_id: "w", daemon_id: "local", provider: "codex", status: "online",
} as const;
const amp = { ...codex, id: "a", provider: "amp" };
const rows = [
  codex, amp,
  { ...codex, id: "old" },
  { ...codex, id: "remote", daemon_id: "other" },
  { ...codex, id: "another", workspace_id: "other" },
];

describe("registered runtimes", () => {
  it("updates after registration retry even when discovery is unchanged", () => {
    const before = status(["c"]);
    const after = status(["a", "c"]);
    const retained = status(["c", "a", "a"]);
    const disconnected = status([], false);
    expect([before, after, retained, disconnected].map(registeredRuntimeCount)).toEqual([1, 2, 2, 0]);
    expect([before, after, retained, disconnected].map((s) => workspaceOnlineCount(s, "w", rows)))
      .toEqual([1, 2, 2, undefined]);
    expect(runtimeStatusSignal(before)).not.toBe(runtimeStatusSignal(after));
    expect(runtimeStatusSignal(after)).toBe(runtimeStatusSignal(retained));
    expect(runtimeStatusSignal(after)).not.toBe(runtimeStatusSignal(status(["c", "a"], false)));
    expect(connectedRegistrations(disconnected)).toBeUndefined();
    expect(workspaceOnlineCount(status([]), "w", rows)).toBe(0);
  });

  it("distinguishes missing or partial data from empty Go slices", () => {
    for (const value of [undefined, {}, [{}], [{ id: "w" }], [{ id: "w", runtimes: ["c", 1] }]]) {
      expect(parseRuntimeRegistrations(value)).toBeUndefined();
    }
    expect(parseRuntimeRegistrations(null)).toEqual([]);
    expect(parseRuntimeRegistrations([{ id: "w", runtimes: null }])).toEqual([{ workspaceId: "w", runtimeIds: [] }]);
    expect(registeredRuntimeCount({ state: "running", agents: ["codex"] })).toBeUndefined();
    expect(workspaceOnlineCount(status(["c"]), "w", undefined)).toBeUndefined();
    expect(workspaceOnlineCount(status(["c"]), "other", rows)).toBeUndefined();
    expect(workspaceOnlineCount(status(["remote"]), "w", rows)).toBeUndefined();
    expect(workspaceOnlineCount(status(["another"]), "w", rows)).toBeUndefined();
    expect(workspaceOnlineCount(status(["c"]), "w", [{ ...codex, status: "offline" }])).toBe(0);
  });

  it("counts each ID once across workspaces and custom profiles, including offline rows", () => {
    const registrations = parseRuntimeRegistrations([
      { id: "w", runtimes: ["c", "profile", "c"] },
      { id: "other", runtimes: ["another"] },
    ])!;
    const source = { probeResult: "registered", daemonId: "local", registrations } as const;
    const profile = { ...codex, id: "profile", profile_id: "custom", status: "offline" } as const;
    const records = new Map([["w", [...rows, profile]], ["other", rows]]);
    expect(summarizeRegistrations(source, records)).toEqual({
      probeResult: "success", runtimeCount: 3, onlineCount: 2, offlineCount: 1, providerSummary: { codex: 3 },
    });
    expect(summarizeRegistrations(source, new Map([["w", rows]]))).toEqual({ probeResult: "error" });
    expect(summarizeRegistrations(source, new Map([["w", [...rows, { ...profile, provider: "" }]], ["other", rows]])))
      .toEqual({ probeResult: "error" });
    const duplicate = parseRuntimeRegistrations([{ id: "w", runtimes: ["c"] }, { id: "other", runtimes: ["c"] }]);
    expect(registeredRuntimeCount({ ...status([]), registrations: duplicate })).toBe(1);
  });
});
