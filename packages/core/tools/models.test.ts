// @vitest-environment node
import { describe, expect, it } from "vitest";
import { buildToolApps } from "./apps";
import { buildToolTree, parseToolCatalog, parseToolRun, parseToolRuns } from "./models";

describe("local Tools data", () => {
  it("builds and filters a sorted directory hierarchy", () => {
    const scripts = [
      { path: "game/engine/run.sh", name: "run.sh" },
      { path: "ai/build.sh", name: "build.sh" },
      { path: "setup.sh", name: "setup.sh" },
    ];
    expect(buildToolTree(scripts).folders.map((folder) => folder.name)).toEqual(["ai", "game"]);
    const filtered = buildToolTree(scripts, "ENGINE");
    expect(filtered.scripts).toEqual([]);
    expect(filtered.folders[0]?.folders[0]?.scripts).toEqual([scripts[0]]);
    expect(buildToolTree(scripts, "missing").folders).toEqual([]);
  });

  it("keeps every script in one ordered phase and pairs debug servers with clients", () => {
    const names = ["server_client.sh", "run_demo.sh", "test_demo.sh", "build_demo_clone.sh",
      "build_demo.sh", "server_debug.sh", "setup_demo.sh", "install_demo.sh", "notes.sh"];
    const scripts = names.map(name => ({ path: "games/demo/" + name, name }));
    const [app] = buildToolApps(scripts);
    expect(app).toMatchObject({ name: "demo", path: "games/demo" });
    expect(app!.phases.map(p => p.phase)).toEqual(["clone", "setup", "build", "install", "test", "run", "debug", "other"]);
    expect(app!.phases.find(p => p.phase === "debug")!.scripts.map(s => s.name))
      .toEqual(["server_debug.sh", "server_client.sh"]);
    expect(app!.phases.flatMap(p => p.scripts.map(s => s.name)).sort()).toEqual([...names].sort());
  });

  it("keeps equal app names separate, includes root scripts and nests phase folders", () => {
    const paths = ["root.zsh", "web/demo/run_demo_client.cmd", "web/demo/run_demo_server.cmd",
      "vm/demo/debug/debug_windows_client.ps1", "vm/demo/debug/debug_windows_server.ps1",
      "vm/demo/debug_windows_server.ps1", "vm/demo/build_vm_debug.bat"];
    const apps = buildToolApps(paths.map(path => ({ path, name: path.split("/").at(-1)! })));
    expect(apps.map(a => a.path)).toEqual(["vm/demo", "web/demo", ""]);
    expect(apps[2]!.phases[0]!.scripts[0]!.path).toBe("root.zsh");
    expect(apps[0]!.phases.map(p => [p.phase, p.scripts.length])).toEqual([["build", 1], ["debug", 3]]);
    expect(apps[1]!.phases.map(p => p.phase)).toEqual(["run"]);
    expect(apps[1]!.phases[0]!.scripts.map(s => s.name)).toEqual(["run_demo_server.cmd", "run_demo_client.cmd"]);
  });

  it("rejects malformed IPC payloads and defaults optional fields", () => {
    expect(() => parseToolCatalog({ scripts: "wrong" })).toThrow();
    expect(() => parseToolRuns({})).toThrow();
    expect(() => parseToolRun(null)).toThrow();
    expect(parseToolCatalog({ root: "/Settings/macbuild", platform: "darwin" }).scripts).toEqual([]);
    expect(parseToolRun({ id: "1", path: "run.sh", status: "future-state", startedAt: "now" })).toMatchObject({ status: "failed", output: "", exitCode: null });
  });
});
