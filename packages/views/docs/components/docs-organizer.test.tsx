import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import { docKeys, useDocSidebarStore } from "@multica/core/docs";
import { setCurrentWorkspace } from "@multica/core/platform";
import type { Agent } from "@multica/core/types";
import en from "../../locales/en/docs.json";
import { DocsOrganizer } from "./docs-organizer";

const api = vi.hoisted(() => ({
  createChatSession: vi.fn(), sendChatMessage: vi.fn(), listChatMessages: vi.fn(), createDoc: vi.fn(),
}));
vi.mock("@multica/core/api", async original => ({ ...await original<object>(), api }));
vi.mock("@multica/core/auth", () => ({
  useAuthStore: (select: (s: { user: { id: string } }) => unknown) => select({ user: { id: "me" } }),
}));
vi.mock("@multica/core/workspace/queries", () => ({
  agentListOptions: () => ({ queryKey: ["agents"], queryFn: async () => [
    { id: "agent", name: "Research", owner_id: "me", runtime_id: "runtime" },
    { id: "private", name: "Private agent", owner_id: "other", permission_mode: "private", runtime_id: "runtime" },
  ] }),
  memberListOptions: () => ({ queryKey: ["members"], queryFn: async () => [{ user_id: "me", role: "member" }] }),
}));
vi.mock("../../chat/components/new-chat-button", () => ({
  AgentPicker: ({ agents, onSelect }: { agents: Agent[]; onSelect: (a: Agent) => void }) =>
    agents.map(a => <button key={a.id} onClick={() => onSelect(a)}>{a.name}</button>),
}));
vi.mock("../../navigation", () => ({ AppLink: (props: React.ComponentProps<"a">) => <a {...props} /> }));
vi.mock("@multica/core/paths", () => ({ useWorkspacePaths: () => ({ docDetail: (id: string) => "/docs/" + id }) }));

const folder = { id: "manual", local: "/tmp/manual", git: "https://gitee.com/team/manual" };
const bridge = {
  knowledgeBase: vi.fn().mockResolvedValue({ folder, topics: ["docs", "inbox"] }),
  list: vi.fn().mockResolvedValue([folder]), read: vi.fn().mockResolvedValue({ source: "local", entries: [{ name: "intro.md", directory: false }] }),
  readLocalFile: vi.fn().mockResolvedValue({ name: "local.txt", text: "Selected text" }),
  saveMarkdown: vi.fn().mockResolvedValue("docs/guide.md"), add: vi.fn(), pick: vi.fn(), remove: vi.fn(),
};
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
beforeEach(async () => {
  localStorage.clear();
  setCurrentWorkspace("demo", "ws");
  await Promise.resolve();
  client.setQueryData(docKeys.tree("ws"), { docs: [], folders: [] });
  api.createChatSession.mockResolvedValue({ id: "sess", workspace_id: "ws", agent_id: "agent" });
  api.sendChatMessage.mockResolvedValue({ task_id: "task" });
  api.createDoc.mockResolvedValue({ id: "out", title: "Guide", visibility: "private", workspaceId: "ws" });
});
afterEach(() => { setCurrentWorkspace(null, null); client.clear(); vi.clearAllMocks(); });

function renderPanel() {
  return render(<QueryClientProvider client={client}>
    <I18nProvider locale="en" resources={{ en: { docs: en } }}>
      <DocsOrganizer workspace="ws" bridge={bridge} navigate={vi.fn()} />
    </I18nProvider>
  </QueryClientProvider>);
}

it("lets the user retry an unreadable URL with pasted text and clears it on source changes", async () => {
  renderPanel();
  fireEvent.click(await screen.findByText("Research"));
  await screen.findByText(folder.local);
  const input = screen.getByRole("textbox", { name: en.organizer.source });
  const url = "https://example.org/blocked";
  fireEvent.change(input, { target: { value: url } });
  const message = { chat_session_id: "sess", role: "assistant", task_id: "task" };
  api.listChatMessages.mockResolvedValueOnce([{ ...message, content: "null" }]);
  fireEvent.click(screen.getByText(en.organizer.add));
  await screen.findByText(en.organizer.pageUnavailable);
  expect(bridge.saveMarkdown).not.toHaveBeenCalled();
  expect(input).toHaveValue(url);
  const text = screen.getByRole("textbox", { name: en.organizer.pageText });
  fireEvent.change(text, { target: { value: "Old page" } });
  fireEvent.change(input, { target: { value: url + "/new" } });
  expect(text).toHaveValue("");
  fireEvent.change(text, { target: { value: "Article text" } });
  api.listChatMessages.mockResolvedValueOnce([{ ...message, content: JSON.stringify({
    title: "Guide", topic: "Manual", folder: "docs", summary: "Summary", points: [],
  }) }]);
  fireEvent.click(screen.getByText(en.organizer.add));
  await screen.findByText("docs/guide.md");
  expect(api.sendChatMessage.mock.calls.at(-1)?.[1]).toContain("Article text");
  expect(bridge.saveMarkdown).toHaveBeenCalledWith("ws", folder.id,
    expect.objectContaining({ content: expect.stringContaining(url + "/new") }));
  expect(input).toHaveValue("");
  expect(screen.queryByRole("textbox", { name: en.organizer.pageText })).toBeNull();
});

it("remembers the eligible agent and target, saves a local index and files a website in the knowledge base", async () => {
  const reply = (value: object) => api.listChatMessages.mockResolvedValue([{
    chat_session_id: "sess", role: "assistant", task_id: "task", content: JSON.stringify(value),
  }]);
  const first = renderPanel();
  fireEvent.click(await screen.findByText("Research"));
  expect(screen.queryByText("Private agent")).toBeNull();
  await screen.findByText(folder.local);
  expect(useDocSidebarStore.getState().docsSource?.id).toBe("manual");
  expect(useDocSidebarStore.getState().organizerAgentId).toBe("agent");
  first.unmount();
  renderPanel();
  expect(screen.queryByRole("combobox")).toBeNull();
  bridge.saveMarkdown.mockResolvedValueOnce("Topics.md");
  reply({ title: "Manual", groups: [{ topic: "Getting started", items: [1] }] });
  fireEvent.click(screen.getByText(en.organizer.index));
  await screen.findByText("Topics.md");
  expect(bridge.saveMarkdown).toHaveBeenCalledWith("ws", folder.id, expect.objectContaining({
    section: null, content: expect.stringContaining("./intro.md"),
  }));
  expect(api.createDoc).not.toHaveBeenCalled();
  const source = screen.getByRole("textbox", { name: en.organizer.source });
  expect(source).toHaveValue("");
  const picker = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  const click = vi.spyOn(picker, "click");
  fireEvent.click(screen.getByRole("button", { name: en.organizer.file }));
  expect(click).toHaveBeenCalledOnce();
  fireEvent.change(picker, { target: { files: [new File(["a"], "source.md")] } });
  expect(source).toHaveValue("source.md");
  fireEvent.change(source, { target: { value: "https://example.org/guide" } });
  reply({ title: "Guide", topic: "Manual", folder: "docs", summary: "Read me", points: [] });
  fireEvent.click(screen.getByText(en.organizer.add));
  await screen.findByText("docs/guide.md");
  expect(bridge.saveMarkdown).toHaveBeenCalledWith("ws", folder.id, expect.objectContaining({
    section: "docs", content: expect.stringContaining("https://example.org/guide"),
  }));
  expect(source).toHaveValue("");
  fireEvent.change(source, { target: { value: "~/Notes/local.txt" } });
  fireEvent.submit(source.closest("form")!);
  await waitFor(() => expect(bridge.saveMarkdown).toHaveBeenCalledTimes(3));
  expect(api.createDoc).not.toHaveBeenCalled();
  expect(bridge.readLocalFile).toHaveBeenCalledWith("ws", "~/Notes/local.txt");
  expect(api.sendChatMessage.mock.calls.at(-1)?.[1]).toContain("Selected text");
  expect(api.sendChatMessage.mock.calls.at(-1)?.[1]).not.toContain("~/Notes/");
  expect(source).toHaveValue("");
});
