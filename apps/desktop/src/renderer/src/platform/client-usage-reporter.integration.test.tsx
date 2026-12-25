import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { DaemonStatus, RuntimeProbeSource } from "../../../shared/daemon-types";
import { DesktopClientUsageReporter } from "./client-usage-reporter";

const api = vi.hoisted(() => ({
  listWorkspaces: vi.fn(async () => [{ id: "w", slug: "lab" }]),
  listRuntimes: vi.fn(),
  upsertClientUsage: vi.fn(),
}));
vi.mock("@multica/core/api", () => ({ api }));
vi.mock("@multica/core/auth", () => ({ useAuthStore: () => "user" }));
vi.mock("@multica/core/platform", () => {
  const storage = new Map();
  return { defaultStorage: { getItem: (key: string) => storage.get(key), setItem: (key: string, value: string) => storage.set(key, value) } };
});
vi.mock("@multica/core/client-usage", () => ({
  getOrCreateInstallId: () => "install",
  utcDay: () => "today",
}));

it("reports a complete registration retry and drops counts on disconnect without a focus event", async () => {
  const client = new QueryClient();
  const registrations = [{ workspaceId: "w", runtimeIds: ["c"] }];
  const source: RuntimeProbeSource = { probeResult: "registered", daemonId: "d", registrations };
  const status: DaemonStatus = { state: "running", centerConnected: true, daemonId: "d", registrations, agents: ["amp", "codex"] };
  let notify!: (s: DaemonStatus) => void;
  const probeRuntimes = vi.fn<() => Promise<RuntimeProbeSource>>().mockResolvedValue(source);
  vi.stubGlobal("daemonAPI", {
    setTargetApiUrl: vi.fn(),
    probeRuntimes,
    onStatusChange: (fn: typeof notify) => { notify = fn; return () => {}; },
  });
  const row = { id: "c", workspace_id: "w", daemon_id: "d", provider: "codex", status: "online" };
  api.listRuntimes.mockResolvedValue([row]);
  const view = render(
    <QueryClientProvider client={client}>
      <DesktopClientUsageReporter apiUrl="https://example.test" />
    </QueryClientProvider>,
  );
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
    view.unmount();
    client.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});
