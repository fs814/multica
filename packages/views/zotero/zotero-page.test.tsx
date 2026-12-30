import type { ReactElement, ReactNode } from "react";
import { cloneElement } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import { setCurrentWorkspace } from "@multica/core/platform";
import type { Agent } from "@multica/core/types";
import type { LocalZoteroBridge } from "@multica/core/zotero";
import enZotero from "../locales/en/zotero.json";
import { ZoteroPage } from "./zotero-page";

const chat = vi.hoisted(() => ({
  createChatSession: vi.fn(), sendChatMessage: vi.fn(), listChatMessages: vi.fn(),
}));
vi.mock("@multica/core/api", async (original) => ({
  ...await original<typeof import("@multica/core/api")>(), api: chat,
}));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws" }));
vi.mock("@multica/core/auth", () => ({
  useAuthStore: (select: (s: { user: { id: string } }) => unknown) => select({ user: { id: "user" } }),
}));
vi.mock("@multica/core/workspace/queries", () => ({
  agentListOptions: () => ({ queryKey: ["agents"], queryFn: async () => [
    { id: "agent", name: "Organizer", owner_id: "user", runtime_id: "runtime" },
    { id: "private", name: "Private", owner_id: "other", permission_mode: "private" },
  ] }),
  memberListOptions: () => ({ queryKey: ["members"], queryFn: async () => [{ user_id: "user", role: "member" }] }),
}));
vi.mock("../chat/components/new-chat-button", () => ({
  AgentPicker: ({ agents, onSelect }: { agents: Agent[]; onSelect: (a: Agent) => void }) =>
    agents.map((agent) => <button key={agent.id} onClick={() => onSelect(agent)}>{agent.name}</button>),
}));

beforeEach(() => {
  setCurrentWorkspace("workspace", "ws");
  vi.clearAllMocks();
  chat.createChatSession.mockResolvedValue({ id: "session", workspace_id: "ws", agent_id: "agent" });
  chat.sendChatMessage.mockResolvedValue({ task_id: "task" });
});

vi.mock("../layout/page-header", () => ({ PageHeader: ({ children }: { children: ReactNode }) => <header>{children}</header>, PAGE_GUTTER: "" }));
// Render the collection picker inline (no portal / open state); cmdk itself is real.
vi.mock("@multica/ui/components/ui/popover", () => ({
  Popover: ({ children }: { children: ReactNode }) => <>{children}</>,
  PopoverTrigger: ({ children, render: el }: { children: ReactNode; render?: ReactElement }) => (el ? cloneElement(el, undefined, children) : <button>{children}</button>),
  PopoverContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

// The right-click menu renders inline while open.
vi.mock("@multica/ui/components/ui/context-menu", () => ({
  ContextMenu: ({ open, children }: { open: boolean; children: ReactNode }) => (open ? <div role="menu">{children}</div> : null),
  ContextMenuContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  ContextMenuItem: ({ children, onClick }: { children: ReactNode; onClick?: () => void }) => <button role="menuitem" onClick={onClick}>{children}</button>,
  ContextMenuSeparator: () => null,
}));

const file = (id: string, name: string, source: string, ext = "pdf", imported: unknown = null) => ({
  id, name, ext, size: 2048, modifiedAt: "2026-10-01T00:00:00Z", month: "2026-10", source, account: "", path: `/x/${name}`, imported,
});

function makeBridge(over: Partial<LocalZoteroBridge> = {}) {
  return {
    feeds: vi.fn().mockResolvedValue({ feeds: [], articles: [] }),
    article: vi.fn().mockResolvedValue(""),
    attachments: vi.fn().mockResolvedValue([
      { key: "AA123456", filename: "manual.pdf", title: "Kernel guide", authors: "Ada Lee", collections: ["Work/RTOS"], pdf: true },
      { key: "BB123456", filename: "notes.docx", title: "Notes", authors: "", collections: [], pdf: false },
    ]),
    openPdf: vi.fn().mockResolvedValue(undefined),
    list: vi.fn().mockResolvedValue({
      roots: [{ source: "wecom", path: "/wecom" }, { source: "downloads", path: "/Downloads" }],
      files: [
        file("a", "paper.pdf", "wecom"),
        file("b", "deck.pptx", "downloads", "pptx"),
        file("c", "old.pdf", "wechat", "pdf", { key: "OLDKEY01", collection: "Papers", at: "now" }),
      ],
    }),
    status: vi.fn().mockResolvedValue({ state: "ready", url: "http://127.0.0.1:23119" }),
    authorize: vi.fn().mockResolvedValue({ remembered: true }),
    collections: vi.fn().mockResolvedValue([{ key: "AAAAAAAA", path: "Papers" }, { key: "BBBBBBBB", path: "Papers/LLM" }]),
    ensureCollection: vi.fn().mockResolvedValue({ key: "CCCCCCCC", path: "Inbox" }),
    organizeFile: vi.fn(async (id: string, collection: string) => ({ id, status: "imported", collection })),
    importFile: vi.fn(async (id: string) => ({ id, status: "imported", key: `K${id}`, collection: "Papers/LLM", trashed: false })),
    reveal: vi.fn().mockResolvedValue(true),
    preview: vi.fn().mockResolvedValue(true),
    trash: vi.fn(async (id: string) => ({ id, trashed: true })),
    rename: vi.fn(async (id: string, name: string) => ({ ...file(`${id}2`, name, "wecom"), path: `/x/${name}` })),
    ...over,
  } satisfies LocalZoteroBridge;
}

it("searches the library without write access and opens PDFs by key while preserving the organizer", async () => {
  const bridge = makeBridge({ status: vi.fn().mockResolvedValue({ state: "needs_key", url: "http://localhost" }) });
  mount(bridge);
  fireEvent.click(await screen.findByRole("checkbox", { name: "Select paper.pdf" }));
  expect(bridge.attachments).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: enZotero.library_mode }));
  expect(await screen.findByText("notes.docx")).toBeVisible();
  expect(screen.queryByText("paper.pdf")).toBeNull();
  expect(screen.getAllByRole("button", { name: /Open in Zathura/ })).toHaveLength(1);
  fireEvent.click(screen.getByRole("checkbox", { name: enZotero.pdf_only }));
  expect(screen.queryByText("notes.docx")).toBeNull();
  const input = screen.getByRole("searchbox", { name: enZotero.library_search });
  fireEvent.change(input, { target: { value: "unknown" } });
  expect(screen.getByText(enZotero.empty)).toBeVisible();
  fireEvent.change(input, { target: { value: "LEE rtos guide manual" } });
  fireEvent.click(screen.getByRole("button", { name: /Open in Zathura/ }));
  await waitFor(() => expect(bridge.openPdf).toHaveBeenCalledWith("AA123456"));
  expect(bridge.authorize).not.toHaveBeenCalled();
  expect(bridge.importFile).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: enZotero.organize_mode }));
  expect(screen.getByText("1 selected")).toBeVisible();
});

function mount(bridge?: LocalZoteroBridge) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}><I18nProvider locale="en" resources={{ en: { zotero: enZotero } }}><ZoteroPage bridge={bridge} /></I18nProvider></QueryClientProvider>);
}

describe("Zotero page", () => {
  it("explains that listing local files needs Desktop", () => {
    mount();
    expect(screen.getByText(enZotero.desktop_required)).toBeVisible();
  });

  it("lists files by source and kind, and shows what is already in Zotero", async () => {
    mount(makeBridge());
    expect(await screen.findByText("paper.pdf")).toBeVisible();
    expect(screen.getByText("In Papers")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /Downloads/ }));
    expect(screen.queryByText("paper.pdf")).toBeNull();
    expect(screen.getByText("deck.pptx")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "All 3" }));
    fireEvent.click(screen.getByRole("button", { name: "Slides" }));
    expect(screen.getByText("deck.pptx")).toBeVisible();
    expect(screen.queryByText("old.pdf")).toBeNull();
  });

  it("shift-click selects and clears the range from the last clicked row", async () => {
    mount(makeBridge());
    await screen.findByText("paper.pdf");
    const box = (name: string) => screen.getByRole("checkbox", { name: `Select ${name}` });
    fireEvent.click(box("paper.pdf"));
    fireEvent.click(box("old.pdf"), { shiftKey: true });
    expect(screen.getByText("3 selected")).toBeVisible();
    expect(box("deck.pptx")).toBeChecked();
    // Shift-unchecking clears the range back to the new anchor.
    fireEvent.click(box("deck.pptx"), { shiftKey: true });
    expect(screen.getByText("1 selected")).toBeVisible();
    expect(box("paper.pdf")).toBeChecked();
    // Shift-click on the row itself (the name cell) extends the selection too.
    fireEvent.click(screen.getByText("old.pdf"), { shiftKey: true });
    expect(screen.getByText("3 selected")).toBeVisible();
  });

  it("sends only selected names to the chosen agent and applies the matching task's plan by index", async () => {
    const bridge = makeBridge();
    chat.listChatMessages.mockResolvedValue([
      { chat_session_id: "session", role: "assistant", task_id: "other", content: "ignore" },
      { chat_session_id: "session", role: "assistant", task_id: "retry", input_task_id: "task",
        content: '[{"index":1,"path":"Talks/AI"},{"index":0,"path":"Papers"}]' },
    ]);
    mount(bridge);
    const organize = screen.getByRole("button", { name: "Organize" });
    expect(organize).toBeDisabled();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select paper.pdf" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select deck.pptx" }));
    expect(screen.getByRole("checkbox", { name: enZotero.trash_originals })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: enZotero.organize_trash })).toBeChecked();
    expect(organize).toBeDisabled();
    fireEvent.click(await screen.findByRole("button", { name: "Organizer" }));
    expect(screen.queryByText("Private")).toBeNull();
    fireEvent.click(organize);
    await waitFor(() => expect(bridge.organizeFile).toHaveBeenCalledTimes(2));
    expect(chat.createChatSession).toHaveBeenCalledWith({ agent_id: "agent", title: "Zotero" }, { workspaceId: "ws" });
    const prompt = chat.sendChatMessage.mock.calls[0]![1];
    expect(JSON.parse(prompt.split("\n").at(-1))).toEqual({
      collections: ["Papers", "Papers/LLM"], files: [{ index: 0, name: "paper.pdf" }, { index: 1, name: "deck.pptx" }],
    });
    expect(bridge.organizeFile).toHaveBeenNthCalledWith(1, "a", "Papers", true);
    expect(bridge.organizeFile).toHaveBeenNthCalledWith(2, "b", "Talks/AI", true);
    expect(bridge.importFile).not.toHaveBeenCalled();
    expect(bridge.trash).not.toHaveBeenCalled();
    expect(await screen.findByText("0 selected")).toBeVisible();
  });

  it("allows keeping agent originals independently of the manual transfer option", async () => {
    const bridge = makeBridge();
    chat.listChatMessages.mockResolvedValue([{ chat_session_id: "session", role: "assistant", task_id: "task",
      content: '[{"index":0,"path":"Papers"}]' }]);
    mount(bridge);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select paper.pdf" }));
    fireEvent.click(screen.getByRole("checkbox", { name: enZotero.organize_trash }));
    fireEvent.click(screen.getByRole("checkbox", { name: enZotero.trash_originals }));
    fireEvent.click(await screen.findByRole("button", { name: "Organizer" }));
    fireEvent.click(screen.getByRole("button", { name: "Organize" }));
    await waitFor(() => expect(bridge.organizeFile).toHaveBeenCalledWith("a", "Papers", false));
    expect(bridge.trash).not.toHaveBeenCalled();
  });

  it("shows a cleanup warning without counting a verified import as a failed transfer", async () => {
    const bridge = makeBridge({ organizeFile: vi.fn().mockResolvedValue({
      id: "a", status: "imported", collection: "Papers", trashed: false, error: "Trash unavailable",
    }) });
    chat.listChatMessages.mockResolvedValue([{ chat_session_id: "session", role: "assistant", task_id: "task",
      content: '[{"index":0,"path":"Papers"}]' }]);
    mount(bridge);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select paper.pdf" }));
    fireEvent.click(await screen.findByRole("button", { name: "Organizer" }));
    fireEvent.click(screen.getByRole("button", { name: "Organize" }));
    expect(await screen.findByText("1 transferred, 0 already in Zotero, 0 failed.")).toBeVisible();
    expect(screen.getByText(/paper.pdf was transferred, but cleanup failed. Trash unavailable/)).toBeVisible();
  });

  it("keeps failed files selected while completing the rest of the original selection", async () => {
    const bridge = makeBridge({ organizeFile: vi.fn().mockRejectedValueOnce(new Error("Upload failed"))
      .mockResolvedValueOnce({ id: "b", status: "imported", collection: "Talks" }) });
    chat.listChatMessages.mockResolvedValue([{ chat_session_id: "session", role: "assistant", task_id: "task",
      content: '[{"index":0,"path":"Papers"},{"index":1,"path":"Talks"}]' }]);
    mount(bridge);
    const paper = await screen.findByRole("checkbox", { name: "Select paper.pdf" });
    const deck = screen.getByRole("checkbox", { name: "Select deck.pptx" });
    fireEvent.click(paper);
    fireEvent.click(deck);
    fireEvent.click(await screen.findByRole("button", { name: "Organizer" }));
    fireEvent.click(screen.getByRole("button", { name: "Organize" }));
    expect(await screen.findByText("paper.pdf: Upload failed")).toBeVisible();
    expect(await screen.findByText("1 transferred, 0 already in Zotero, 1 failed.")).toBeVisible();
    expect(paper).toBeChecked();
    expect(deck).not.toBeChecked();
  });

  it("leaves the selection and Zotero untouched for an out-of-scope plan", async () => {
    const bridge = makeBridge();
    chat.listChatMessages.mockResolvedValue([{ chat_session_id: "session", role: "assistant", task_id: "task",
      content: '[{"index":1,"path":"Other"}]' }]);
    mount(bridge);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select paper.pdf" }));
    fireEvent.click(await screen.findByRole("button", { name: "Organizer" }));
    fireEvent.click(screen.getByRole("button", { name: "Organize" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("invalid Zotero plan");
    expect(bridge.organizeFile).not.toHaveBeenCalled();
    expect(bridge.ensureCollection).not.toHaveBeenCalled();
    expect(screen.getByText("1 selected")).toBeVisible();
  });

  it("filters collections by what is typed and transfers into the chosen one", async () => {
    const bridge = makeBridge();
    mount(bridge);
    await screen.findByText("paper.pdf");
    fireEvent.click(screen.getByRole("checkbox", { name: "Select paper.pdf" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select deck.pptx" }));
    expect(screen.getByText("2 selected")).toBeVisible();
    const search = screen.getByRole("combobox", { name: enZotero.collection_search });
    fireEvent.change(search, { target: { value: "llm pap" } });
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Papers/LLM", "Create “llm pap” and transfer"]);
    fireEvent.change(search, { target: { value: "papers/llm" } });
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Papers/LLM"]);
    fireEvent.click(screen.getByRole("option", { name: "Papers/LLM" }));
    await waitFor(() => expect(bridge.importFile).toHaveBeenCalledTimes(2));
    expect(bridge.importFile).toHaveBeenCalledWith("a", "BBBBBBBB", false);
    expect(bridge.importFile).toHaveBeenCalledWith("b", "BBBBBBBB", false);
    expect(await screen.findByText("2 transferred, 0 already in Zotero, 0 failed.")).toBeVisible();
    expect(screen.getByText("0 selected")).toBeVisible();
    expect(search).toHaveValue("");
  });

  it("creates a typed collection, honours move-to-Trash and reports failures", async () => {
    const bridge = makeBridge({
      organizeFile: vi.fn(async (id: string, collection: string) => ({ id, status: "imported", collection })),
    importFile: vi.fn(async (id: string) => (id === "a"
        ? { id, status: "imported", key: "K1", collection: "Inbox/2026", trashed: true }
        : { id, status: "failed", error: "disk gone" })),
    });
    mount(bridge);
    await screen.findByText("paper.pdf");
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all shown files" }));
    fireEvent.click(screen.getByRole("checkbox", { name: enZotero.trash_originals }));
    fireEvent.change(screen.getByRole("combobox", { name: enZotero.collection_search }), { target: { value: " Inbox / 2026 " } });
    fireEvent.click(screen.getByRole("option", { name: "Create “Inbox/2026” and transfer" }));
    await waitFor(() => expect(bridge.ensureCollection).toHaveBeenCalledWith("Inbox/2026"));
    await waitFor(() => expect(bridge.importFile).toHaveBeenCalledTimes(3));
    expect(bridge.importFile).toHaveBeenCalledWith("a", "CCCCCCCC", true);
    const summary = await screen.findByText(/1 transferred, 0 already in Zotero, 2 failed\./);
    expect(within(summary.parentElement!).getByText("deck.pptx: disk gone")).toBeDefined();
  });

  it("previews a file on double-click of its name and reports a failed preview", async () => {
    const bridge = makeBridge({ preview: vi.fn().mockRejectedValueOnce(new Error("No application knows how to open it")).mockResolvedValue(true) });
    mount(bridge);
    fireEvent.doubleClick(await screen.findByText("deck.pptx"));
    await waitFor(() => expect(bridge.preview).toHaveBeenCalledWith("b"));
    expect(await screen.findByRole("alert")).toHaveTextContent("No application knows how to open it");
    expect(screen.getByText("paper.pdf")).toHaveAttribute("title", "/x/paper.pdf\nDouble-click to preview");
    fireEvent.click(screen.getByText("paper.pdf"));
    expect(bridge.preview).toHaveBeenCalledTimes(1);
  });

  it("moves one file to Trash after a second, confirming click", async () => {
    const bridge = makeBridge();
    mount(bridge);
    await screen.findByText("paper.pdf");
    fireEvent.click(screen.getByRole("button", { name: "Move paper.pdf to Trash" }));
    expect(bridge.trash).not.toHaveBeenCalled();
    const confirm = screen.getByRole("button", { name: "Move to Trash?" });
    fireEvent.blur(confirm); // leaving the button disarms it
    expect(screen.queryByRole("button", { name: "Move to Trash?" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Move paper.pdf to Trash" }));
    fireEvent.click(screen.getByRole("button", { name: "Move to Trash?" }));
    await waitFor(() => expect(bridge.trash).toHaveBeenCalledWith("a"));
    expect(await screen.findByText("1 moved to Trash.")).toBeVisible();
    await waitFor(() => expect(bridge.list).toHaveBeenCalledTimes(2));
  });

  it("moves the selected files to Trash and reports the ones that failed", async () => {
    const bridge = makeBridge({
      trash: vi.fn(async (id: string) => { if (id === "b") throw new Error("Operation not permitted"); return { id, trashed: true }; }),
    });
    mount(bridge);
    await screen.findByText("paper.pdf");
    expect(screen.getByRole("button", { name: "Move 0 to Trash" })).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select paper.pdf" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select deck.pptx" }));
    fireEvent.click(screen.getByRole("button", { name: "Move 2 to Trash" }));
    fireEvent.click(screen.getByRole("button", { name: "Move to Trash?" }));
    await waitFor(() => expect(bridge.trash).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("1 moved to Trash.")).toBeVisible();
    expect(screen.getByText("deck.pptx: Operation not permitted")).toBeVisible();
    expect(screen.getByText("1 selected")).toBeVisible(); // the failed one stays selected
  });

  it("shows progress and drops trashed rows while a big batch is still running", async () => {
    const pending = new Map<string, () => void>();
    const bridge = makeBridge({
      trash: vi.fn((id: string) => new Promise<{ id: string; trashed: true }>((resolve) => pending.set(id, () => resolve({ id, trashed: true })))),
    });
    mount(bridge);
    await screen.findByText("paper.pdf");
    fireEvent.click(screen.getByRole("checkbox", { name: enZotero.select_all }));
    fireEvent.click(screen.getByRole("button", { name: "Move 3 to Trash" }));
    fireEvent.click(screen.getByRole("button", { name: "Move to Trash?" }));
    expect(await screen.findByText("Moving 0 of 3 to Trash…")).toBeVisible();
    await waitFor(() => expect(pending.size).toBe(3)); // run concurrently, not one by one
    pending.get("a")!();
    expect(await screen.findByText("Moving 1 of 3 to Trash…")).toBeVisible();
    await waitFor(() => expect(screen.queryByText("paper.pdf")).toBeNull());
    expect(screen.getByText("2 selected")).toBeVisible();
    pending.get("b")!();
    pending.get("c")!();
    expect(await screen.findByText("3 moved to Trash.")).toBeVisible();
    expect(screen.queryByText(/Moving \d+ of 3/)).toBeNull();
  });

  it("opens a right-click menu whose items preview, reveal and trash that file", async () => {
    const bridge = makeBridge();
    mount(bridge);
    fireEvent.contextMenu(await screen.findByText("deck.pptx"));
    expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Preview", "Rename…", "Show in folder", "Move to Trash"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Preview" }));
    await waitFor(() => expect(bridge.preview).toHaveBeenCalledWith("b"));
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.contextMenu(screen.getByText("paper.pdf"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Show in folder" }));
    expect(bridge.reveal).toHaveBeenCalledWith("a");
    fireEvent.contextMenu(screen.getByText("paper.pdf"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Move to Trash" }));
    await waitFor(() => expect(bridge.trash).toHaveBeenCalledWith("a"));
  });

  it("renames inline from the menu: Enter saves, Esc cancels, and errors are shown", async () => {
    const bridge = makeBridge({
      rename: vi.fn()
        .mockRejectedValueOnce(new Error('A file named "x.pdf" already exists in that folder'))
        .mockImplementation(async (id: string, name: string) => ({ ...file(`${id}2`, name, "wecom") })),
    });
    mount(bridge);
    fireEvent.contextMenu(await screen.findByText("paper.pdf"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename…" }));
    const input = screen.getByRole("textbox", { name: "New name for paper.pdf" });
    expect(input).toHaveValue("paper.pdf");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "New name for paper.pdf" })).toBeNull();
    expect(bridge.rename).not.toHaveBeenCalled();

    fireEvent.contextMenu(screen.getByText("paper.pdf"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename…" }));
    fireEvent.change(screen.getByRole("textbox", { name: "New name for paper.pdf" }), { target: { value: "x.pdf" } });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "New name for paper.pdf" }), { key: "Enter" });
    expect(await screen.findByRole("alert")).toHaveTextContent("already exists");

    fireEvent.contextMenu(screen.getByText("paper.pdf"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename…" }));
    fireEvent.change(screen.getByRole("textbox", { name: "New name for paper.pdf" }), { target: { value: "  2026 paper.pdf " } });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "New name for paper.pdf" }), { key: "Enter" });
    await waitFor(() => expect(bridge.rename).toHaveBeenLastCalledWith("a", "2026 paper.pdf"));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "New name for paper.pdf" })).toBeNull());
    await waitFor(() => expect(bridge.list).toHaveBeenCalledTimes(3));
  });

  it("offers Authorize when Zotero has no key yet and explains a disabled local API", async () => {
    const bridge = makeBridge({
      status: vi.fn().mockResolvedValue({ state: "needs_key", url: "u" }),
      authorize: vi.fn().mockResolvedValue({ remembered: false }),
    });
    mount(bridge);
    fireEvent.click(await screen.findByRole("button", { name: "Authorize" }));
    await waitFor(() => expect(bridge.authorize).toHaveBeenCalled());
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select paper.pdf" }));
    fireEvent.click(await screen.findByRole("button", { name: "Organizer" }));
    expect(screen.getByText(enZotero.status_needs_key)).toBeVisible();
    expect(screen.getByRole("button", { name: "Organize" })).toBeDisabled();
    expect(screen.getByRole("button", { name: enZotero.transfer })).toBeDisabled();

    const disabled = makeBridge({ status: vi.fn().mockResolvedValue({ state: "disabled", url: "u" }) });
    const view = mount(disabled);
    expect(await view.findByText(enZotero.status_disabled)).toBeVisible();
  });
});

it("reads and filters feeds without loading remote HTML or writing to Zotero", async () => {
  const feeds = vi.fn().mockResolvedValue({
    feeds: [{ id: 2, name: "Graphics" }, { id: 3, name: "Systems" }],
    articles: [
      { id: "2:A", feedId: 2, title: "Lights &amp; color", authors: "Ada", url: "https://example.org/light", date: "2026-01-03", unread: true },
      { id: "3:B", feedId: 3, title: "Virtual memory", authors: "Lee", url: "javascript:alert(1)", date: "2026-01-01", unread: false },
    ],
  });
  const article = vi.fn(async (id: string) => id === "2:A"
    ? "<p>Direct &amp; indirect</p><img src='https://example.org/tracker'><script>bad()</script>" : "");
  const bridge = makeBridge({ feeds, article });
  mount(bridge);
  expect(feeds).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: enZotero.feeds_mode }));
  expect(await screen.findByText("Direct & indirect")).toBeVisible();
  expect(article).toHaveBeenCalledWith("2:A");
  expect(screen.getByRole("article").querySelector("img,script")).toBeNull();
  expect(screen.getByRole("link", { name: enZotero.feed_original })).toHaveAttribute("href", "https://example.org/light");
  fireEvent.click(screen.getByRole("button", { name: /Virtual memory/ }));
  expect(await screen.findByText(enZotero.feed_no_text)).toBeVisible();
  expect(screen.queryByRole("link")).toBeNull();
  const search = screen.getByRole("searchbox", { name: enZotero.feed_search });
  fireEvent.change(search, { target: { value: "lee systems" } });
  expect(screen.queryByRole("button", { name: /Lights/ })).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: enZotero.feed_unread }));
  expect(screen.getByText(enZotero.feed_no_matches)).toBeVisible();
  fireEvent.change(search, { target: { value: "" } });
  expect(await screen.findByRole("heading", { name: "Lights & color" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: enZotero.refresh }));
  await waitFor(() => expect(feeds).toHaveBeenCalledTimes(2));
  expect(bridge.authorize).not.toHaveBeenCalled();
  expect(bridge.importFile).not.toHaveBeenCalled();
});

it("shows how to add subscriptions when the feed list is empty", async () => {
  const bridge = makeBridge();
  mount(bridge);
  fireEvent.click(screen.getByRole("button", { name: enZotero.feeds_mode }));
  expect(await screen.findByText(enZotero.feed_empty)).toBeVisible();
  expect(bridge.article).not.toHaveBeenCalled();
});
