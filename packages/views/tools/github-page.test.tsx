import userEvent from "@testing-library/user-event";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import type { Agent } from "@multica/core/types";
import type { GithubBridge, GithubMerge, GithubRepository, ToolRun } from "@multica/core/tools";
import tools from "../locales/en/tools.json";
import { GithubPage } from "./github-page";

const suggest = vi.hoisted(() => vi.fn());
vi.mock("@multica/core/tools", async original => ({
  ...await original<object>(), suggestConflictResolution: suggest,
}));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws" }));
vi.mock("@multica/core/auth", () => ({
  useAuthStore: (select: (s: { user: { id: string } }) => unknown) => select({ user: { id: "me" } }),
}));
vi.mock("@multica/core/workspace/queries", () => ({
  agentListOptions: () => ({ queryKey: ["agents"], queryFn: async () => [
    { id: "agent", name: "Merge helper", owner_id: "me", runtime_id: "runtime" },
    { id: "other-helper", name: "Other helper", owner_id: "me", runtime_id: "runtime" },
    { id: "private", name: "Private agent", owner_id: "other", permission_mode: "private", runtime_id: "runtime" },
    { id: "archived", name: "Retired agent", owner_id: "me", archived_at: "today", runtime_id: "runtime" },
  ] }),
  memberListOptions: () => ({ queryKey: ["members"], queryFn: async () => [{ user_id: "me", role: "member" }] }),
}));
vi.mock("../chat/components/new-chat-button", () => ({
  AgentPicker: ({ agents, onSelect }: { agents: Agent[]; onSelect: (a: Agent) => void }) =>
    agents.map(a => <button key={a.id} onClick={() => onSelect(a)}>{a.name}</button>),
}));

vi.mock("../layout/page-header", () => ({
  PageHeader: ({ children }: { children: React.ReactNode }) => <header>{children}</header>, PAGE_GUTTER: "",
}));

const fork: GithubRepository = {
  name: "alice/editor", parent: "org/editor", originalBranch: "trunk", private: true, archived: false,
  path: "/source/editor", defaultBranch: "main", localBranch: "main", cloned: true,
  build: ["build_editor.sh"], run: ["run_editor.sh", "run_client.sh"],
};
const other = { ...fork, name: "alice/app", path: "/source/app", parent: null, cloned: false, localBranch: null, build: [], run: [] };

function mount(desktop = true, clone = false, merge: GithubMerge | null = null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const run: ToolRun = { id: "1", path: fork.name, label: "build_editor.sh", status: "running",
    startedAt: "now", finishedAt: null, pid: 55, exitCode: null, output: "Building editor", truncated: false };
  let history: ToolRun[] = [];
  const bridge = {
    list: vi.fn(async () => ({ account: "alice", repositories: [fork, clone && history.length ?
      { ...other, cloned: true, localBranch: "main", build: ["make"] } : other] })),
    branches: vi.fn(async () => ["main", "release"]),
    review: vi.fn(async () => ({ revision: "abc:def", staged: ["readme.md"], unstaged: ["local.txt"] })),
    conflictInput: vi.fn(async () => ({ version: "file-version", hunks: [
      { before: "", local: "left", original: "right", after: "" },
    ] })),
    applyConflict: vi.fn(async () => run),
    mergeState: vi.fn(async () => merge),
    runs: vi.fn(async () => history),
    start: vi.fn(async () => {
      const result: ToolRun = clone ? { ...run, path: other.name, status: "succeeded", label: "clone · main" } : run;
      history = [result];
      return result;
    }),
    output: vi.fn(async () => history[0]),
    stop: vi.fn(async () => { history = [{ ...run, status: "stopped" }]; return history[0]; }),
  } satisfies GithubBridge;
  render(<QueryClientProvider client={client}>
    <I18nProvider locale="en" resources={{ en: { tools } }}><GithubPage bridge={desktop ? bridge : undefined} /></I18nProvider>
  </QueryClientProvider>);
  return bridge;
}

afterEach(() => vi.restoreAllMocks());

it("explains desktop access on web", () => {
  mount(false);
  expect(screen.getByText(tools.github.desktop)).toBeVisible();
});

it("connects repository links, local actions, filtering and output to their own row", async () => {
  const bridge = mount();
  const editor = within(await screen.findByRole("row", { name: /alice\/editor/ }));
  expect(editor.getByRole("link", { name: "org/editor" })).toHaveAttribute("href", "https://github.com/org/editor");
  await waitFor(() => expect(editor.getByRole("button", { name: tools.github.pull })).toBeEnabled());
  expect(screen.getAllByRole("button", { name: tools.github.sync })).toHaveLength(1);
  expect(bridge.branches).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "org/editor" } });
  expect(screen.queryByText("alice/app")).toBeNull();
  fireEvent.click(editor.getByRole("button", { name: tools.phases.build }));
  await screen.findByText("Building editor");
  expect(bridge.start).toHaveBeenCalledWith(fork.name, "build", "main", "build_editor.sh");
  fireEvent.click(screen.getByRole("button", { name: tools.stop }));
  await screen.findByText(tools.stopped);
  expect(bridge.stop).toHaveBeenCalledWith("1");
});

it("loads branches on demand, blocks mismatched local actions and confirms the selected sync", async () => {
  const bridge = mount();
  const editor = within(await screen.findByRole("row", { name: /alice\/editor/ }));
  const user = userEvent.setup();
  await user.click(editor.getByRole("button", { name: tools.github.branch }));
  await user.click(await screen.findByRole("option", { name: "release" }));
  expect(editor.getByRole("button", { name: tools.github.pull })).toBeDisabled();
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
  const sync = editor.getByRole("button", { name: tools.github.sync });
  fireEvent.click(sync);
  expect(bridge.start).not.toHaveBeenCalled();
  fireEvent.click(sync);
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("release"));
  await waitFor(() => expect(bridge.start).toHaveBeenCalledWith(fork.name, "sync", "release", undefined));
});

it("offers clone for remote-only repositories and disables build until cloned", async () => {
  const bridge = mount(true, true);
  const app = within(await screen.findByRole("row", { name: /alice\/app/ }));
  expect(app.getByRole("button", { name: tools.phases.build })).toBeDisabled();
  fireEvent.click(app.getByRole("button", { name: tools.phases.clone }));
  await app.findByText("make");
  expect(app.getByRole("button", { name: tools.phases.build })).toBeEnabled();
  expect(app.getByRole("button", { name: tools.github.pull })).toBeEnabled();
  await waitFor(() => expect(bridge.start).toHaveBeenCalledWith(other.name, "clone", "main", undefined));
});

it("confirms the original branch and local destination independently from Sync fork and Pull", async () => {
  const bridge = mount();
  const button = await screen.findByRole("button", { name: tools.github.pullOriginal });
  await waitFor(() => expect(button).toBeEnabled());
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
  fireEvent.click(button);
  expect(bridge.start).not.toHaveBeenCalled();
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("org/editor@trunk"));
  const user = userEvent.setup();
  bridge.branches.mockResolvedValueOnce([...Array.from({ length: 200 }, (_, i) => "feature/" + i), "release"]);
  await user.click(screen.getByRole("button", { name: tools.github.source }));
  await user.type(screen.getByPlaceholderText(tools.github.source), "relea");
  await user.click(await screen.findByRole("option", { name: "release" }));
  expect(bridge.branches).toHaveBeenCalledWith(fork.name, true);
  fireEvent.click(button);
  expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining("/source/editor@main"));
  await waitFor(() => expect(bridge.start).toHaveBeenCalledWith(fork.name, "upstream", "main", "release"));
});

it("shows conflict choices, prevents premature finish, and asks before replacing edits", async () => {
  const bridge = mount(true, false, { head: "abc", conflicts: [{ path: "test.txt", local: true, original: true }], staged: [] });
  const open = await screen.findByRole("button", { name: tools.github.resolve + " (1)" });
  fireEvent.click(open);
  expect(screen.getByRole("button", { name: tools.github.pull })).toBeDisabled();
  expect(screen.getByRole("button", { name: tools.github.finish })).toBeDisabled();
  expect(screen.getAllByText("test.txt")[0]).toBeVisible();
  vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
  fireEvent.click(screen.getByRole("button", { name: tools.github.ours }));
  expect(bridge.start).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: tools.github.theirs }));
  await waitFor(() => expect(bridge.start).toHaveBeenCalledWith(fork.name, "theirs", "main", "test.txt", "abc"));
});

it("places Commit & Push after Run, previews the destination, and requires a message for staged changes", async () => {
  const bridge = mount();
  const user = userEvent.setup();
  const editor = await screen.findByRole("row", { name: /alice\/editor/ });
  const cells = within(editor).getAllByRole("cell");
  expect(cells.at(-2)).toHaveTextContent(tools.phases.run);
  const button = within(cells.at(-1)!).getByRole("button", { name: tools.github.publish });
  await waitFor(() => expect(button).toBeEnabled());
  expect(bridge.review).not.toHaveBeenCalled();
  await user.click(button);
  const panel = within(await screen.findByRole("dialog"));
  await panel.findByText("readme.md");
  expect(panel.getByText(/alice\/editor@main/)).toBeVisible();
  expect(panel.getByText("local.txt")).toBeVisible();
  const submit = panel.getByRole("button", { name: tools.github.publish });
  expect(submit).toBeDisabled();
  await user.type(panel.getByRole("textbox"), "Update editor");
  expect(bridge.start).not.toHaveBeenCalled();
  await user.click(submit);
  await waitFor(() => expect(bridge.start).toHaveBeenCalledWith(fork.name, "publish", "main", "Update editor", "abc:def"));
});

it("can push an existing local merge without another commit", async () => {
  const bridge = mount();
  bridge.review.mockResolvedValue({ revision: "abc:def", staged: [], unstaged: [] });
  const editor = within(await screen.findByRole("row", { name: /alice\/editor/ }));
  const button = editor.getByRole("button", { name: tools.github.publish });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  fireEvent.click(await screen.findByRole("button", { name: tools.github.push }));
  await waitFor(() => expect(bridge.start).toHaveBeenCalledWith(fork.name, "publish", "main", undefined, "abc:def"));
});

it("asks one permitted workspace agent and stages only the reviewed replacement", async () => {
  const bridge = mount(true, false, { head: "abc", conflicts: [{ path: "test.txt", local: true, original: true }], staged: [] });
  suggest.mockResolvedValueOnce(["left and right"]);
  fireEvent.click(await screen.findByRole("button", { name: tools.github.resolve + " (1)" }));
  const ask = screen.getByRole("button", { name: tools.github.agent.ask });
  expect(ask).toBeDisabled();
  fireEvent.click(await screen.findByText("Merge helper"));
  expect(screen.queryByText("Private agent")).toBeNull();
  expect(screen.queryByText("Retired agent")).toBeNull();
  expect(bridge.conflictInput).not.toHaveBeenCalled();
  fireEvent.click(ask);
  const editor = await screen.findByDisplayValue("left and right");
  expect(bridge.conflictInput).toHaveBeenCalledWith(fork.name, "main", "abc", "test.txt");
  expect(suggest).toHaveBeenCalledWith("ws", "agent", "test.txt", expect.objectContaining({ version: "file-version" }), expect.any(AbortSignal));
  expect(bridge.applyConflict).not.toHaveBeenCalled();
  fireEvent.change(editor, { target: { value: "combined" } });
  fireEvent.click(screen.getByRole("button", { name: tools.github.agent.apply }));
  await waitFor(() => expect(bridge.applyConflict).toHaveBeenCalledWith(fork.name, "main", "abc",
    { file: "test.txt", version: "file-version", replacements: ["combined"] }));
  expect(bridge.start).not.toHaveBeenCalled();
});

it("separates file read errors from malformed replies and never stages failed suggestions", async () => {
  const { ConflictResolutionError } = await import("@multica/core/tools");
  const bridge = mount(true, false, { head: "abc", conflicts: [{ path: "file.h", local: true, original: true }], staged: [] });
  bridge.conflictInput.mockRejectedValueOnce(new Error("No markers"));
  suggest.mockRejectedValueOnce(new ConflictResolutionError("invalid"));
  fireEvent.click(await screen.findByRole("button", { name: tools.github.resolve + " (1)" }));
  fireEvent.click(await screen.findByText("Merge helper"));
  const ask = screen.getByRole("button", { name: tools.github.agent.ask });
  fireEvent.click(ask);
  await screen.findByText(tools.github.agent.readFailed);
  fireEvent.click(ask);
  await screen.findByText(tools.github.agent.invalid);
  expect(bridge.applyConflict).not.toHaveBeenCalled();
  expect(screen.queryByText(tools.github.agent.apply)).toBeNull();
});

it("stops a wrong agent, clears the selection and ignores its late reply after switching agents", async () => {
  const bridge = mount(true, false, { head: "abc", conflicts: [{ path: "test.txt", local: true, original: true }], staged: [] });
  let first!: AbortSignal;
  let finish!: (reply: string[]) => void;
  suggest.mockImplementationOnce((_ws, _id, _file, _input, signal: AbortSignal) => {
    first = signal;
    return new Promise(resolve => { finish = resolve; });
  }).mockResolvedValueOnce(["new suggestion"]);
  fireEvent.click(await screen.findByRole("button", { name: tools.github.resolve + " (1)" }));
  fireEvent.click(await screen.findByText("Merge helper"));
  fireEvent.click(screen.getByRole("button", { name: tools.github.agent.ask }));
  await waitFor(() => expect(first).toBeDefined());
  fireEvent.click(await screen.findByRole("button", { name: tools.stop }));
  expect(first.aborted).toBe(true);
  expect(await screen.findByRole("button", { name: tools.github.agent.ask })).toBeDisabled();
  fireEvent.click(screen.getByText("Other helper"));
  fireEvent.click(screen.getByRole("button", { name: tools.github.agent.ask }));
  await screen.findByDisplayValue("new suggestion");
  expect(suggest).toHaveBeenLastCalledWith("ws", "other-helper", "test.txt", expect.anything(), expect.any(AbortSignal));
  await act(async () => { finish(["wrong suggestion"]); });
  expect(screen.getByDisplayValue("new suggestion")).toBeInTheDocument();
  expect(screen.queryByDisplayValue("wrong suggestion")).toBeNull();
  expect(bridge.applyConflict).not.toHaveBeenCalled();
  expect(bridge.start).not.toHaveBeenCalled();
});

it.each([true, false])("shows whether the server confirmed Stop (%s)", async confirmed => {
  mount(true, false, { head: "abc", conflicts: [{ path: "test.txt", local: true, original: true }], staged: [] });
  let ready = false;
  suggest.mockImplementationOnce((_ws, _id, _file, _input, signal: AbortSignal) => new Promise((_, reject) => {
    ready = true;
    signal.addEventListener("abort", () => reject(confirmed ? signal.reason : new Error("offline")), { once: true });
  }));
  fireEvent.click(await screen.findByRole("button", { name: tools.github.resolve + " (1)" }));
  fireEvent.click(await screen.findByText("Merge helper"));
  fireEvent.click(screen.getByRole("button", { name: tools.github.agent.ask }));
  await waitFor(() => expect(ready).toBe(true));
  fireEvent.click(await screen.findByRole("button", { name: tools.stop }));
  await screen.findByText(confirmed ? tools.stopped : tools.github.agent.stopFailed);
  expect(screen.queryByText(tools.github.agent.failed)).toBeNull();
  expect(screen.queryByText(tools.github.agent.apply)).toBeNull();
});
