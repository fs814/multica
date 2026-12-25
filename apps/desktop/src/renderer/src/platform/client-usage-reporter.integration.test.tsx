import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { DaemonStatus, RuntimeProbeSource } from "../../../shared/daemon-types";
import { runtimeListOptions } from "@multica/core/runtimes/queries";
import { workspaceOnlineCount } from "./runtime-counts";
import { DesktopClientUsageReporter } from "./client-usage-reporter";

const storage = vi.hoisted(() => new Map<string, string>());
const api = vi.hoisted(() => ({
  listWorkspaces: vi.fn(async () => [{ id: "w", slug: "lab" }, { id: "w2", slug: "other" }]),
  listRuntimes: vi.fn(),
  upsertClientUsage: vi.fn(),
}));
vi.mock("@multica/core/api", () => ({ api }));
vi.mock("@multica/core/auth", () => ({ useAuthStore: () => "user" }));
vi.mock("@multica/core/platform", () => ({
  defaultStorage: {
    getItem: (key: string) => storage.get(key),
    setItem: (key: string, value: string) => storage.set(key, value),
  },
}));
vi.mock("@multica/core/client-usage", () => ({
  getOrCreateInstallId: () => "install",
  utcDay: () => "today",
}));

beforeEach(() => {
  storage.clear();
  vi.clearAllMocks();
});

function renderReporter(registrations: { workspaceId: string; runtimeIds: string[] }[]) {
  const client = new QueryClient();
  const source: RuntimeProbeSource = { probeResult: "registered", daemonId: "d", registrations };
  const status: DaemonStatus = {
    state: "running", centerConnected: true, daemonId: "d", registrations, agents: ["amp", "codex"],
  };
  let notify!: (s: DaemonStatus) => void;
  const probeRuntimes = vi.fn<() => Promise<RuntimeProbeSource>>().mockResolvedValue(source);
  vi.stubGlobal("daemonAPI", {
    setTargetApiUrl: vi.fn(),
    probeRuntimes,
    onStatusChange: (fn: typeof notify) => { notify = fn; return () => {}; },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <DesktopClientUsageReporter apiUrl="https://example.test" />
    </QueryClientProvider>,
  );
  return {
    client, source, status, notify, probeRuntimes,
    dispose() {
      view.unmount();
      client.clear();
      vi.unstubAllGlobals();
    },
  };
}

it("reports a complete registration retry and drops counts on disconnect without a focus event", async () => {
  const registrations = [{ workspaceId: "w", runtimeIds: ["c"] }];
  const row = { id: "c", workspace_id: "w", daemon_id: "d", provider: "codex", status: "online" };
  api.listRuntimes.mockResolvedValue([row]);
  const { status, notify, probeRuntimes, dispose } = renderReporter(registrations);
  try {
    notify(status);
    await waitFor(() => expect(api.upsertClientUsage).toHaveBeenCalledTimes(1));
    expect(api.listRuntimes).toHaveBeenCalledWith({ workspace_id: "w", owner: undefined }, "lab");
    registrations[0]!.runtimeIds.push("a");
    api.listRuntimes.mockResolvedValue([row, { ...row, id: "a", provider: "amp" }]);
    notify(status);
    await waitFor(() => expect(api.upsertClientUsage).toHaveBeenLastCalledWith({
      install_id: "install",
      runtime: { probe_result: "success", runtime_count: 2, provider_summary: { codex: 1, amp: 1 }, online_count: 2, offline_count: 0 },
    }));
    probeRuntimes.mockResolvedValue({ probeResult: "error" });
    notify({ ...status, centerConnected: false });
    await waitFor(() => expect(api.upsertClientUsage).toHaveBeenLastCalledWith({
      install_id: "install", runtime: { probe_result: "error" },
    }));
  } finally {
    dispose();
  }
});

it.each([
  { scenario: "a delayed heartbeat", workspace: "w", missing: false },
  { scenario: "a missing row in an unopened workspace", workspace: "w2", missing: true },
])("reconciles $scenario after reconnect without focus or new IDs", async ({ workspace, missing }) => {
  let pending = false;
  api.listRuntimes.mockImplementation(async ({ workspace_id }) => {
    const delayed = pending && workspace_id === workspace;
    const row = {
      workspace_id, daemon_id: "d", provider: "codex", status: delayed ? "offline" : "online",
      ...(workspace_id === "w" ? { id: "c" } : { id: "p", profile_id: "custom" }),
    };
    const remote = { ...row, id: "r", daemon_id: "other" };
    return delayed && missing ? [remote] : [row, remote];
  });
  const success = (online: number) => ({
    install_id: "install",
    runtime: {
      probe_result: "success", runtime_count: 2, provider_summary: { codex: 2 },
      online_count: online, offline_count: 2 - online,
    },
  });
  const error = { install_id: "install", runtime: { probe_result: "error" } };
  const { client, source, status, notify, probeRuntimes, dispose } = renderReporter([
    { workspaceId: "w", runtimeIds: ["c"] },
    { workspaceId: "w2", runtimeIds: ["p"] },
  ]);
  try {
    notify(status);
    await waitFor(() => expect(api.upsertClientUsage).toHaveBeenLastCalledWith(success(2)));
    expect(api.listRuntimes).toHaveBeenCalledWith({ workspace_id: "w2", owner: undefined }, "other");
    probeRuntimes.mockResolvedValue({ probeResult: "error" });
    notify({ ...status, centerConnected: false });
    await waitFor(() => expect(api.upsertClientUsage).toHaveBeenLastCalledWith(error));

    pending = true;
    probeRuntimes.mockResolvedValue(source);
    api.listRuntimes.mockClear();
    notify(status);
    await waitFor(() => expect(api.listRuntimes).toHaveBeenCalledTimes(2));
    expect(api.upsertClientUsage).toHaveBeenLastCalledWith(missing ? error : success(1));

    if (!missing) {
      // A second stale read should throttle further requests until the cache changes.
      notify({ ...status, uptime: "5s" });
      await waitFor(() => expect(api.listRuntimes).toHaveBeenCalledTimes(4));
      probeRuntimes.mockClear();
      notify({ ...status, uptime: "10s" });
      await Promise.resolve();
      expect(probeRuntimes).not.toHaveBeenCalled();
    }
    pending = false;
    if (!missing) {
      const rows = await client.fetchQuery({ ...runtimeListOptions("w"), staleTime: 0 });
      expect(workspaceOnlineCount(status, "w", rows)).toBe(1);
    }
    notify({ ...status, uptime: "15s" });
    await waitFor(() => expect(api.upsertClientUsage).toHaveBeenLastCalledWith(success(2)));
    expect(api.upsertClientUsage.mock.calls.map(([report]) => report)).toEqual(
      missing ? [success(2), error, success(2)] : [success(2), error, success(1), success(2)],
    );
    probeRuntimes.mockClear();
    notify({ ...status, uptime: "20s" });
    notify({ ...status, uptime: "25s" });
    await Promise.resolve();
    expect(probeRuntimes).not.toHaveBeenCalled();
  } finally {
    dispose();
  }
});
