import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import { setCurrentWorkspace } from "@multica/core/platform";
import { browserDocFolders } from "@multica/core/docs";
import type { DocFolderBridge } from "@multica/core/docs/linked-folders";
import docs from "../../locales/en/docs.json";
import { LinkedFolders } from "./linked-folders";

function mount(bridge?: DocFolderBridge) {
  const client = new QueryClient();
  function TestFolders() {
    const [view, navigate] = useState("add");
    return <LinkedFolders workspace="ws" bridge={bridge} view={view} navigate={navigate} />;
  }
  return render(<QueryClientProvider client={client}>
    <I18nProvider locale="en" resources={{ en: { docs } }}>
      <TestFolders />
    </I18nProvider>
  </QueryClientProvider>);
}

afterEach(() => { setCurrentWorkspace(null, null); vi.unstubAllGlobals(); });

it("links immediately on Browse and reuses the saved upstream when the local checkout changes", async () => {
  const old = { id: crypto.randomUUID(), local: "/old/manual", git: "https://github.com/org/manual" };
  const updated = { ...old, local: "/current/clone" };
  const bridge = {
    list: vi.fn().mockResolvedValueOnce([old]).mockResolvedValue([updated]),
    pick: vi.fn().mockResolvedValue(updated.local), add: vi.fn().mockResolvedValue(updated),
    remove: vi.fn(), read: vi.fn().mockResolvedValue({ source: "local", entries: [] }),
  };
  mount(bridge);
  await screen.findByText(old.local);
  fireEvent.click(screen.getByRole("button", { name: docs.linked.browse }));
  expect(await screen.findByText(docs.linked.empty)).toBeVisible();
  expect(bridge.add).toHaveBeenCalledWith("ws", updated.local, "");
  expect(screen.getByTitle(updated.local)).toBeVisible();
  expect(screen.getByText(updated.git)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: docs.linked.title }));
  expect(screen.queryByText(old.local)).toBeNull();
  expect(screen.getAllByText(updated.git)).toHaveLength(1);
});

it("preserves a manual upstream entered before browsing", async () => {
  const bridge = {
    list: vi.fn().mockResolvedValue([]), pick: vi.fn().mockResolvedValue("/tmp/clone"),
    add: vi.fn(), remove: vi.fn(), read: vi.fn(),
  };
  mount(bridge);
  const url = "https://gitee.com/team/manual";
  fireEvent.change(screen.getByLabelText(docs.linked.remote), { target: { value: url } });
  fireEvent.click(screen.getByRole("button", { name: docs.linked.browse }));
  await waitFor(() => expect(screen.getByLabelText(docs.linked.local)).toHaveValue("/tmp/clone"));
  expect(bridge.add).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: docs.linked.add }));
  await waitFor(() => expect(bridge.add).toHaveBeenCalledWith("ws", "/tmp/clone", url));
});

it("pairs a directory, browses Markdown and rechecks the source on refresh", async () => {
  const folder = { id: crypto.randomUUID(), local: "/tmp/books", git: "https://gitee.com/org/books/tree/main/docs" };
  const bridge = {
    list: vi.fn().mockResolvedValueOnce([]).mockResolvedValue([folder]),
    add: vi.fn().mockResolvedValueOnce(null).mockResolvedValue(folder), pick: vi.fn().mockResolvedValue(folder.local), remove: vi.fn(),
    read: vi.fn().mockResolvedValueOnce({ source: "local", entries: [{ name: "Guide", directory: true }] })
      .mockResolvedValueOnce({ source: "local", entries: [{ name: "hello.md", directory: false }] })
      .mockResolvedValueOnce({ source: "local", text: "# My Guide\n![external](https://example.org/img)" })
      .mockResolvedValueOnce({ source: "gitee.com", text: "# Remote Guide\n[Next](../next.md) [Outside](../../outside.md)" })
      .mockResolvedValueOnce({ source: "gitee.com", text: "# Next page" }),
  };
  mount(bridge);
  fireEvent.click(await screen.findByRole("button", { name: docs.linked.browse }));
  await waitFor(() => expect(screen.getByLabelText(docs.linked.local)).toHaveValue(folder.local));
  expect(await screen.findByText(docs.linked.manual)).toBeVisible();
  fireEvent.change(screen.getByLabelText(docs.linked.remote), { target: { value: folder.git } });
  fireEvent.click(screen.getByRole("button", { name: docs.linked.add }));
  fireEvent.click(await screen.findByRole("button", { name: "Guide" }));
  expect(bridge.add).toHaveBeenCalledWith("ws", folder.local, folder.git);
  fireEvent.click(await screen.findByRole("button", { name: "hello.md" }));
  expect(await screen.findByRole("heading", { name: "My Guide" })).toBeVisible();
  expect(screen.queryByRole("img")).toBeNull();
  expect(bridge.read).toHaveBeenLastCalledWith("ws", folder.id, ["Guide", "hello.md"]);
  fireEvent.click(screen.getByRole("button", { name: docs.linked.refresh }));
  expect(await screen.findByRole("heading", { name: "Remote Guide" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Outside" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  expect(await screen.findByRole("heading", { name: "Next page" })).toBeVisible();
  expect(bridge.read).toHaveBeenLastCalledWith("ws", folder.id, ["next.md"]);
  fireEvent.click(screen.getByRole("button", { name: docs.linked.title }));
  fireEvent.click(await screen.findByRole("button", { name: docs.linked.unlink }));
  await waitFor(() => expect(bridge.remove).toHaveBeenCalledWith("ws", folder.id));
});

it("uses only public Git links on web and keeps them in this workspace", async () => {
  setCurrentWorkspace("folder-tests", "ws");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json([])));
  mount();
  fireEvent.change(await screen.findByLabelText(docs.linked.remote), { target: { value: "https://github.com/org/guide" } });
  expect(screen.queryByLabelText(docs.linked.local)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: docs.linked.add }));
  expect(await screen.findByText(docs.linked.empty)).toBeVisible();
  const saved = await browserDocFolders.list("ws");
  expect(saved).toHaveLength(1);
  setCurrentWorkspace("other", "ws2");
  expect(await browserDocFolders.list("ws2")).toEqual([]);
  setCurrentWorkspace("folder-tests", "ws");
  await browserDocFolders.remove("ws", saved[0]!.id);
});
