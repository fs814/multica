import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, it, expect, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import { setCurrentWorkspace } from "@multica/core/platform";
import { useWebLinksStore } from "@multica/core/web-links";
import type { Agent } from "@multica/core/types";
import en from "../locales/en/web-links.json";
import { WebPage } from "./web-page";

const chat = vi.hoisted(() => ({
  createChatSession: vi.fn(), sendChatMessage: vi.fn(), listChatMessages: vi.fn(),
}));
const external = vi.hoisted(() => vi.fn());
vi.mock("../platform/open-external", () => ({ openExternal: external }));
vi.mock("../layout/page-header", () => ({ PageHeader: () => null, PAGE_GUTTER: "" }));
vi.mock("@multica/core/api", async original => ({ ...await original<object>(), api: chat }));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws" }));
vi.mock("@multica/core/auth", () => ({
  useAuthStore: (select: (s: { user: { id: string } }) => unknown) => select({ user: { id: "me" } }),
}));
vi.mock("@multica/core/workspace/queries", () => ({
  agentListOptions: () => ({ queryKey: ["agents"], queryFn: async () => [
    { id: "agent", name: "Research", owner_id: "me", runtime_id: "runtime" },
    { id: "private", name: "Private", owner_id: "other", permission_mode: "private", runtime_id: "runtime" },
    { id: "unbound", name: "Unbound", owner_id: "me", runtime_id: "" },
  ] }),
  memberListOptions: () => ({ queryKey: ["members"], queryFn: async () => [{ user_id: "me", role: "member" }] }),
}));
vi.mock("../chat/components/new-chat-button", () => ({
  AgentPicker: ({ agents, onSelect }: { agents: Agent[]; onSelect: (a: Agent) => void }) =>
    agents.map(agent => <button key={agent.id} onClick={() => onSelect(agent)}>{agent.name}</button>),
}));

const existing = { id: "local", name: "Local", url: "https://saved.example/", category: "Code" };
beforeEach(async () => {
  setCurrentWorkspace("workspace", "ws");
  await Promise.resolve();
  useWebLinksStore.setState({ links: [existing], collapsed: ["Code"] });
  vi.resetAllMocks();
  chat.createChatSession.mockResolvedValue({ id: "session", workspace_id: "ws", agent_id: "agent" });
  chat.sendChatMessage.mockResolvedValue({ task_id: "task" });
});

async function submit(content: string) {
  chat.listChatMessages.mockResolvedValue([{ chat_session_id: "session", role: "assistant", task_id: "task", content }]);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><I18nProvider locale="en" resources={{ en: { "web-links": en } }}>
    <WebPage />
  </I18nProvider></QueryClientProvider>);
  const search = screen.getByRole("button", { name: en.search });
  fireEvent.change(screen.getByRole("searchbox", { name: en.query }), { target: { value: "new docs" } });
  expect(search).toBeDisabled();
  fireEvent.click(await screen.findByRole("button", { name: "Research" }));
  expect(screen.queryByText("Private")).toBeNull();
  expect(screen.queryByText("Unbound")).toBeNull();
  fireEvent.click(search);
}

it("lets the user preview, select and categorize sites without disclosing or overwriting saved links", async () => {
  await submit(JSON.stringify([
    { name: "Docs", url: "https://docs.example", collection: "code", description: "Reference" },
    { name: "Skip", url: "https://skip.example", collection: "Books" },
    { name: "Saved", url: "https://saved.example", collection: "Unrelated" },
    { name: "Guide", url: "https://guide.example", collection: "Books" },
  ]));
  expect(await screen.findByText("Reference")).toBeVisible();
  expect(chat.createChatSession).toHaveBeenCalledWith({ agent_id: "agent", title: "Web search" }, { workspaceId: "ws" });
  expect(chat.sendChatMessage.mock.calls[0]![1]).not.toContain("saved.example");
  expect(external).not.toHaveBeenCalled();
  const filter = screen.getByRole("searchbox", { name: en.search_saved });
  fireEvent.change(filter, { target: { value: "local" } });
  expect(screen.getByRole("heading", { name: "Local" })).toBeVisible();
  expect(screen.getByRole("searchbox", { name: en.query })).toHaveValue("new docs");
  expect(chat.sendChatMessage).toHaveBeenCalledTimes(1);
  fireEvent.change(filter, { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Docs" }));
  expect(external).toHaveBeenCalledWith("https://docs.example/");
  expect(screen.getByRole("checkbox", { name: "Select Saved" })).toHaveAttribute("aria-disabled", "true");
  expect(screen.getByLabelText("Collection for Docs")).toHaveValue("Code");
  fireEvent.click(screen.getByLabelText("Select Skip"));
  fireEvent.change(screen.getByLabelText("Collection for Guide"), { target: { value: "Reading" } });
  expect(useWebLinksStore.getState().links).toEqual([existing]);
  fireEvent.click(screen.getByRole("button", { name: "Organize into collections (2)" }));
  expect(useWebLinksStore.getState().links).toEqual([existing,
    expect.objectContaining({ name: "Docs", category: "Code", url: "https://docs.example/" }),
    expect.objectContaining({ name: "Guide", category: "Reading", url: "https://guide.example/" }),
  ]);
  expect(screen.getByRole("region", { name: "Reading" })).toBeVisible();
  await waitFor(() => expect(screen.queryByRole("button", { name: /Organize into collections/ })).toBeNull());
  expect(screen.queryByText("Skip")).toBeNull();
  expect(screen.getByRole("searchbox", { name: en.query })).toHaveValue("");
  expect(useWebLinksStore.getState().collapsed).toEqual([]);
  fireEvent.change(screen.getByRole("searchbox", { name: en.query }), { target: { value: "another search" } });
  expect(screen.getByRole("button", { name: en.search })).toBeEnabled();
});

it("keeps the search and collection edits available for retry when saving fails", async () => {
  const { saveResults } = useWebLinksStore.getState();
  useWebLinksStore.setState({ saveResults: () => { throw new Error("Storage full"); } });
  try {
    await submit(JSON.stringify([{ name: "Docs", url: "https://docs.example", collection: "Code" }]));
    fireEvent.change(await screen.findByLabelText("Collection for Docs"), { target: { value: "Reading" } });
    fireEvent.click(screen.getByRole("button", { name: "Organize into collections (1)" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(en.save_error);
    expect(screen.getByRole("searchbox", { name: en.query })).toHaveValue("new docs");
    expect(screen.getByLabelText("Collection for Docs")).toHaveValue("Reading");
    expect(screen.getByRole("button", { name: "Organize into collections (1)" })).toBeEnabled();
  } finally {
    useWebLinksStore.setState({ saveResults });
  }
});

it("reports bad agent output without saving or opening it", async () => {
  await submit("I cannot search the web");
  expect(await screen.findByRole("alert")).toHaveTextContent(en.search_error);
  expect(useWebLinksStore.getState().links).toEqual([existing]);
  expect(external).not.toHaveBeenCalled();
});

it("dismisses an empty result and resets the search", async () => {
  await submit("[]");
  await waitFor(() => expect(screen.getByText(en.no_results)).toBeVisible());
  fireEvent.click(screen.getByRole("button", { name: en.dismiss }));
  await waitFor(() => expect(screen.queryByText(en.no_results)).toBeNull());
});
