import type { ToolScript } from "./models";

const phases = ["clone", "setup", "build", "install", "test", "run", "debug", "other"] as const;
export type ToolPhase = typeof phases[number];
export interface ToolApp {
  name: string;
  path: string;
  phases: { phase: ToolPhase; scripts: ToolScript[] }[];
}

function phaseName(value: string): ToolPhase | undefined {
  return phases.find(phase => phase !== "other" && phase === value);
}

// A dedicated phase directory such as unreal6/debug belongs to its parent app.
export function toolAppPath(scriptPath: string): string {
  const parts = scriptPath.split("/");
  parts.pop();
  if (parts.length > 1 && phaseName(parts.at(-1)!.toLowerCase())) parts.pop();
  return parts.join("/");
}

function scriptPhase(script: ToolScript, appPath: string): ToolPhase {
  const folder = script.path.slice(appPath.length + 1).split("/");
  if (folder.length > 1) {
    const phase = phaseName(folder[0]!.toLowerCase());
    if (phase) return phase;
  }
  const tokens = script.name.toLowerCase().replace(/\.[^.]*$/, "").split(/[._-]+/);
  const first = tokens[0]!;
  const last = tokens.at(-1)!;
  // Settings uses build_<app>_clone, build_<app>_setup and build_<app>_run.
  if (first === "build" && ["clone", "setup", "run", "install", "test"].includes(last)) {
    return phaseName(last)!;
  }
  if (["start", "launch"].includes(first)) return "run";
  if (["download", "fetch"].includes(first)) return "clone";
  if (["prepare", "configure", "init"].includes(first)) return "setup";
  if (["compile", "make"].includes(first)) return "build";
  // Keep run_<app>_server/client in Run, and server_debug/client in Debug.
  return phaseName(first) ?? phaseName(last)
    ?? (tokens.some(part => ["debug", "server", "client"].includes(part)) ? "debug" : "other");
}

function buttonOrder(script: ToolScript) {
  const tokens = script.name.toLowerCase().split(/[._-]+/);
  return tokens.includes("client") ? 2 : tokens.includes("server") ? 0 : 1;
}

export function buildToolApps(scripts: ToolScript[]): ToolApp[] {
  const groups = new Map<string, Map<ToolPhase, ToolScript[]>>();
  for (const script of scripts) {
    const path = toolAppPath(script.path);
    const phase = scriptPhase(script, path);
    const app = groups.get(path) ?? new Map<ToolPhase, ToolScript[]>();
    const buttons = app.get(phase) ?? [];
    buttons.push(script);
    app.set(phase, buttons);
    groups.set(path, app);
  }
  return Array.from(groups, ([path, grouped]) => ({
    path,
    name: path.split("/").at(-1) ?? "",
    phases: phases.flatMap(phase => {
      const buttons = grouped.get(phase);
      if (!buttons) return [];
      buttons.sort((a, b) => buttonOrder(a) - buttonOrder(b) || a.name.localeCompare(b.name));
      return [{ phase, scripts: buttons }];
    }),
  })).sort((a, b) => Number(!a.path) - Number(!b.path) || a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
}
