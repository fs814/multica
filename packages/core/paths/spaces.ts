/**
 * Workspace "spaces": the top-level groups the app rail switches between.
 *
 * Every workspace page belongs to at most one space, keyed by its route
 * segment (`/{slug}/{segment}/...`). The rail highlights the space of the
 * current route, and the shell decides from the space which panel to show.
 */

export type AppSpaceId =
  | "work"
  | "docs"
  | "team"
  | "chat"
  | "autopilots"
  | "clis"
  | "tools"
  | "servers"
  | "github"
  | "web"
  | "zotero"
  | "localApps"
  | "containers"
  | "settings";

/** Settings lives in the rail footer rather than the space list. */
export type RailSpaceId = Exclude<AppSpaceId, "settings">;

/** Spaces in rail order. */
export const RAIL_SPACES: readonly RailSpaceId[] = [
  "work",
  "docs",
  "team",
  "chat",
  "autopilots",
  "clis",
  "tools",
  "servers",
  "github",
  "web",
  "zotero",
  "localApps",
  "containers",
];

const SPACE_BY_SEGMENT: Record<string, AppSpaceId> = {
  // The full notification list; its sidebar section heads the Work panel.
  inbox: "work",
  "my-issues": "work",
  issues: "work",
  projects: "work",
  views: "work",
  "workflow-issues": "work",
  agents: "team",
  squads: "team",
  members: "team",
  skills: "team",
  docs: "docs",
  apps: "team",
  runtimes: "team",
  usage: "team",
  clis: "clis",
  tools: "tools",
  servers: "servers",
  github: "github",
  web: "web",
  zotero: "zotero",
  "local-apps": "localApps",
  containers: "containers",
  chat: "chat",
  autopilots: "autopilots",
  // Workflows are the other automation surface: they live beside Autopilot.
  workflows: "autopilots",
  "workflow-instances": "autopilots",
  "workflow-runs": "autopilots",
  "workflow-test-runs": "autopilots",
  settings: "settings",
};

/**
 * The space a workspace-scoped path or full URL belongs to, or null for
 * routes outside every space (attachment previews, unknown segments).
 */
export function spaceForPath(path: string): AppSpaceId | null {
  const pathname = path.split(/[?#]/)[0] ?? "";
  const segment = pathname.split("/").filter(Boolean)[1] ?? "";
  return SPACE_BY_SEGMENT[segment] ?? null;
}
