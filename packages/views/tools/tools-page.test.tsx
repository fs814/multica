import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import type { LocalToolsBridge } from "@multica/core/tools";
import enTools from "../locales/en/tools.json";
import { ToolsPage } from "./tools-page";

vi.mock("../layout/page-header", () => ({ PageHeader: ({ children }: { children: React.ReactNode }) => <header>{children}</header>, PAGE_GUTTER: "" }));

function mount(bridge?: LocalToolsBridge) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}><I18nProvider locale="en" resources={{ en: { tools: enTools } }}><ToolsPage bridge={bridge} /></I18nProvider></QueryClientProvider>);
}

describe("Tools page", () => {
  it("explains local execution availability on web", () => {
    mount();
    expect(screen.getByText(enTools.desktop_required)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Run" })).toBeNull();
  });
  it("browses folders, runs a selected script and restores running state on remount", async () => {
    const running = { id: "run-1", path: "game/run.sh", status: "running", startedAt: "now", pid: 42, output: "Building…" };
    let runs: unknown[] = [];
    const bridge = {
      catalog: vi.fn().mockResolvedValue({ root: "/Settings/macbuild", platform: "darwin", scripts: [{ path: "game/run.sh", name: "run.sh" }] }),
      runs: vi.fn(async () => runs),
      run: vi.fn(async () => { runs = [running]; return running; }),
      output: vi.fn().mockResolvedValue(running),
      stop: vi.fn().mockResolvedValue(running),
    };
    const view = mount(bridge);
    expect(await screen.findByText("/Settings/macbuild")).toBeVisible();
    fireEvent.click(screen.getByText("game"));
    fireEvent.click(screen.getByRole("button", { name: "run.sh" }));
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await waitFor(() => expect(bridge.run).toHaveBeenCalledWith("game/run.sh"));
    expect(await screen.findByRole("button", { name: "Running" })).toBeDisabled();
    expect(await screen.findByText("Building…")).toBeVisible();
    view.unmount();
    mount(bridge);
    await screen.findByText("1 running");
    fireEvent.click(screen.getByText("game"));
    fireEvent.click(screen.getByRole("button", { name: "run.sh Running" }));
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(bridge.stop).toHaveBeenCalledWith("run-1"));
    expect(bridge.run).toHaveBeenCalledTimes(1);
  });
  it("runs paired buttons independently and shares output and stop controls with Scripts", async () => {
    const paths = ["game/demo/server_debug.sh", "game/demo/server_client.sh", "game/demo/build_demo.sh", "web/other/run.sh"];
    const scripts = paths.map(path => ({ path, name: path.split("/").at(-1)! }));
    const runs: { id: string; path: string; status: string; startedAt: string; output: string }[] = [];
    const bridge = {
      catalog: vi.fn().mockResolvedValue({ root: "/Settings/macbuild", platform: "darwin", scripts }),
      runs: vi.fn(async () => [...runs]),
      run: vi.fn(async (path: string) => {
        const run = { id: "id-" + path, path, status: "running", startedAt: "now", output: "log " + path };
        runs.unshift(run);
        return run;
      }),
      output: vi.fn(async (id: string) => runs.find(r => r.id === id)),
      stop: vi.fn(async (id: string) => ({ ...runs.find(r => r.id === id), status: "stopped" })),
    };
    mount(bridge);
    await screen.findByText("game");
    fireEvent.click(screen.getByRole("button", { name: "Apps" }));
    const phase = within(await screen.findByRole("group", { name: "Debug" }));
    const server = phase.getByRole("button", { name: "Run server_debug.sh" });
    const client = phase.getByRole("button", { name: "Run server_client.sh" });
    expect(screen.getByRole("group", { name: "Build" })).toBeVisible();
    expect(bridge.run).not.toHaveBeenCalled();
    fireEvent.click(server);
    expect(await screen.findByText("log " + paths[0])).toBeVisible();
    expect(server).toBeDisabled();
    expect(client).toBeEnabled();
    fireEvent.click(client);
    expect(await screen.findByText("log " + paths[1])).toBeVisible();
    expect(bridge.run.mock.calls.map(([path]) => path)).toEqual(paths.slice(0, 2));
    fireEvent.click(phase.getByRole("button", { name: "Output server_debug.sh" }));
    expect(await screen.findByText("log " + paths[0])).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Scripts" }));
    expect(screen.getAllByText("2 running").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(bridge.stop).toHaveBeenCalledWith("id-" + paths[0]));
    expect(bridge.run).toHaveBeenCalledTimes(2);
  });

  it("searches by app or filename and keeps both scripts in the matching app available", async () => {
    const paths = ["one/demo/run.sh", "two/demo/debug_client.sh", "two/demo/debug_server.sh"];
    const bridge = {
      catalog: vi.fn().mockResolvedValue({ root: "/macbuild", platform: "darwin",
        scripts: paths.map(path => ({ name: path.split("/").at(-1), path })) }),
      runs: vi.fn().mockResolvedValue([]), run: vi.fn(), output: vi.fn(), stop: vi.fn(),
    };
    mount(bridge);
    fireEvent.click(await screen.findByRole("button", { name: "Apps" }));
    const search = await screen.findByRole("textbox", { name: "Search apps or scripts" });
    fireEvent.change(search, { target: { value: "DEMO" } });
    expect(screen.getAllByRole("button", { name: /^demo / })).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "demo two/demo" }));
    expect(screen.getByRole("button", { name: "Run debug_server.sh" })).toBeVisible();
    fireEvent.change(search, { target: { value: "CLIENT" } });
    expect(screen.queryByText("one/demo")).toBeNull();
    expect(screen.getByRole("button", { name: "Run debug_server.sh" })).toBeVisible();
    fireEvent.change(search, { target: { value: "not-found" } });
    expect(screen.getByText(enTools.empty)).toBeVisible();
    expect(screen.queryByRole("group", { name: "Debug" })).toBeNull();
    expect(bridge.run).not.toHaveBeenCalled();
  });

  it("reports discovery errors and permits retry", async () => {
    const bridge: LocalToolsBridge = { catalog: vi.fn().mockRejectedValue(new Error("Settings directory not found")), runs: vi.fn().mockResolvedValue([]), run: vi.fn(), output: vi.fn(), stop: vi.fn() };
    mount(bridge);
    expect(await screen.findByRole("alert")).toHaveTextContent("Settings directory not found");
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(bridge.catalog).toHaveBeenCalledTimes(2));
  });
});
