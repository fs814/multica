// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setCurrentWorkspace } from "../platform/workspace-storage";
import { organizeDocs, parseDocLocation } from "./organize";

const api = vi.hoisted(() => ({ createDoc: vi.fn(), getDoc: vi.fn() }));
const reply = vi.hoisted(() => vi.fn());
vi.mock("../api", () => ({ api }));
vi.mock("../chat/agent-reply", () => ({ requestAgentReply: reply }));
const folder = { id: "docs", git: "https://github.com/team/manual", local: "/private/checkout" };
const store = { knowledgeBase: vi.fn(), list: vi.fn(), read: vi.fn(), add: vi.fn(), remove: vi.fn(), pick: vi.fn(), saveMarkdown: vi.fn() };
const request = { workspace: "ws", agentId: "agent-a", store, folder, signal: new AbortController().signal };
const url = { type: "url", url: "https://example.org/guide" } as const;
const result = { title: "Runbooks", topic: "Ops", folder: "devops", summary: "Summary", points: ["Reboot"] };

beforeEach(() => {
  setCurrentWorkspace("demo", "ws");
  vi.resetAllMocks();
  store.knowledgeBase.mockResolvedValue({ folder, topics: ["devops", "inbox"] });
  store.saveMarkdown.mockResolvedValue("devops/runbooks.md");
  store.read.mockImplementation(async (_ws, _id, parts: string[]) => ({ source: "local", entries: parts.length
    ? [{ name: "two.md", directory: false }]
    : [{ name: "one.md", directory: false }, { name: "nested", directory: true }] }));
  reply.mockResolvedValue(JSON.stringify(result));
  api.createDoc.mockResolvedValue({ id: "new", visibility: "private", workspaceId: "ws" });
});
afterEach(() => setCurrentWorkspace(null, null));

it("organizes nested paths with the chosen agent and keeps the original files untouched", async () => {
  reply.mockResolvedValue(JSON.stringify({ title: "Index", groups: [{ topic: "Setup", items: [2, 1] }] }));
  await organizeDocs({ ...request, source: { type: "index" } });
  const prompt = reply.mock.calls[0]![3];
  expect(reply.mock.calls[0]!.slice(0, 2)).toEqual(["ws", "agent-a"]);
  expect(prompt).toContain("nested/two.md");
  expect(prompt).not.toContain(folder.local);
  expect(store.saveMarkdown).toHaveBeenCalledWith("ws", folder.id, {
    title: "Index", section: null, content: expect.stringContaining("[nested/two.md](<./nested/two.md>)"),
  });
  expect(store.remove).not.toHaveBeenCalled();
  expect(api.createDoc).not.toHaveBeenCalled();
});

it.each([[1], [2, 2], [1, 3]])("rejects incomplete, duplicated or invented index references %#", async (...items) => {
  reply.mockResolvedValue(JSON.stringify({ title: "Index", groups: [{ topic: "Setup", items }] }));
  await expect(organizeDocs({ ...request, source: { type: "index" } })).rejects.toThrow();
  expect(store.saveMarkdown).not.toHaveBeenCalled();
});

it("classifies large folders in groups while preserving every individual file link", async () => {
  store.read.mockImplementation(async (_ws, _id, parts: string[]) => ({ source: "local",
    entries: parts.length
      ? Array.from({ length: 20 }, (_, j) => ({ name: j + " guide.md", directory: false }))
      : Array.from({ length: 75 }, (_, i) => ({ name: "group" + i, directory: true })),
  }));
  reply.mockResolvedValue(JSON.stringify({ title: "Library", groups: [{ topic: "Topics", items: Array.from({ length: 75 }, (_, i) => i + 1) }] }));
  const saved = await organizeDocs({ ...request, source: { type: "index" } });
  expect(saved.partial).toBe(false);
  const lines = store.saveMarkdown.mock.calls[0]![2].content.split("\n").filter((s: string) => s.startsWith("- ["));
  expect(new Set(lines).size).toBe(1500);
  expect(reply.mock.calls[0]![3]).not.toContain("19 guide.md");
});

it("always files a website under the chosen knowledge topic, even from another open folder", async () => {
  const other = { ...folder, id: "other", local: "/some/other/folder" };
  expect(await organizeDocs({ ...request, folder: other, source: url })).toMatchObject({ filename: "devops/runbooks.md" });
  expect(store.saveMarkdown).toHaveBeenCalledWith("ws", folder.id, {
    title: result.title, section: "devops", content: expect.stringContaining(url.url),
  });
  expect(api.createDoc).not.toHaveBeenCalled();
});

it("distinguishes a blocked website from agent and destination failures", async () => {
  reply.mockResolvedValueOnce("null");
  await expect(organizeDocs({ ...request, source: url })).rejects.toMatchObject({ reason: "pageUnavailable" });
  for (const response of [null, "invalid JSON", "{}"]) {
    reply.mockResolvedValueOnce(response);
    await expect(organizeDocs({ ...request, source: url })).rejects.toMatchObject({ reason: "agentFailed" });
  }
  expect(store.saveMarkdown).not.toHaveBeenCalled();
  store.saveMarkdown.mockRejectedValueOnce(new Error("Read-only folder"));
  await expect(organizeDocs({ ...request, source: url })).rejects.toMatchObject({ reason: "saveFailed" });
});

it("uses pasted text without requesting a web fetch and keeps the URL as the citation", async () => {
  const text = "正文".repeat(16000) + "excluded";
  const saved = await organizeDocs({ ...request, source: { ...url, text } });
  const prompt = reply.mock.calls[0]![3];
  expect(prompt).toContain(text.slice(0, 32000));
  expect(prompt).not.toContain("excluded");
  expect(prompt).not.toContain(url.url);
  expect(saved.partial).toBe(true);
  const content = store.saveMarkdown.mock.calls[0]![2].content;
  expect(content).toContain("Excerpt · [" + url.url + "](<" + url.url + ">)");
  expect(content).not.toContain("正文");
});

it("preserves local source text without sending its absolute path or treating it as rendered Markdown", async () => {
  const text = "Original note\n~~~\n![example](https://example.org/img)";
  const readLocalFile = vi.fn().mockResolvedValue({ name: "notes.md", text });
  await organizeDocs({ ...request, store: { ...store, readLocalFile }, source: { type: "path", path: "/tmp/notes.md" } });
  expect(store.saveMarkdown.mock.calls[0]![2].content).toContain("~~~~text\n" + text + "\n~~~~");
  expect(reply.mock.calls[0]![3]).not.toContain("/tmp/");
});

it("sends unknown topic suggestions to the inbox", async () => {
  reply.mockResolvedValueOnce(JSON.stringify({ ...result, folder: "../outside" }));
  await organizeDocs({ ...request, source: url });
  expect(store.saveMarkdown).toHaveBeenCalledWith("ws", folder.id, expect.objectContaining({ section: "inbox" }));
});

it("distinguishes pasted URLs, local paths, and files relative to a linked folder", () => {
  expect(parseDocLocation(" www.example.org ", false, false)).toEqual({ type: "url", url: "https://www.example.org/" });
  for (const path of ["~/Notes/One.md", "/tmp/notes file.txt", "C:\\work\\notes.md", "file:///tmp/a.md"]) {
    expect(parseDocLocation(path, true, false)).toEqual({ type: "path", path });
    expect(parseDocLocation(path, false, true)).toBeNull();
  }
  expect(parseDocLocation("./guides/one.md", false, true)).toEqual({ type: "current", path: "guides/one.md" });
  for (const bad of ["../outside.md", "https://user:pass@example.org/docs.md", "file:///tmp/app.exe", "data:secret.md"]) {
    expect(parseDocLocation(bad, true, true)).toBeNull();
  }
});

it("reads relative file locations only from the selected folder", async () => {
  store.read.mockResolvedValueOnce({ source: "local", text: "Reference content" });
  await organizeDocs({ ...request, source: { type: "current", path: "notes/one.md" } });
  expect(store.read).toHaveBeenCalledWith("ws", folder.id, ["notes", "one.md"]);
  expect(reply.mock.calls[0]![3]).toContain("Reference content");
});

it("never starts an agent task after cancelling a pasted file request", async () => {
  const readLocalFile = vi.fn().mockResolvedValue(null);
  await expect(organizeDocs({ ...request, store: { ...store, readLocalFile }, source: { type: "path", path: "/tmp/x.md" } }))
    .rejects.toMatchObject({ name: "AbortError" });
  expect(reply).not.toHaveBeenCalled();
});

it("does not start a task for unsafe URLs or a mismatched workspace document", async () => {
  await expect(organizeDocs({ ...request, source: { type: "url", url: "file:///tmp/secret" } })).rejects.toThrow();
  api.getDoc.mockResolvedValue({ workspaceId: "other", id: "guide", content: "other" });
  await expect(organizeDocs({ ...request, source: { type: "doc", id: "guide" } })).rejects.toThrow();
  expect(reply).not.toHaveBeenCalled();
});

it("uses the actual workspace document as the citation and limits long inputs", async () => {
  api.getDoc.mockResolvedValue({ workspaceId: "ws", id: "guide", title: "Guide", content: "text".repeat(10000) });
  const saved = await organizeDocs({ ...request, source: { type: "doc", id: "guide" } });
  expect(saved.partial).toBe(true);
  expect(store.saveMarkdown).toHaveBeenCalledWith("ws", folder.id, expect.objectContaining({ content: expect.stringContaining("mention://doc/guide") }));
});

it("does not save an output after unlinking or switching workspaces", async () => {
  store.knowledgeBase.mockResolvedValueOnce(null);
  await expect(organizeDocs({ ...request, source: url })).rejects.toThrow();
  reply.mockImplementationOnce(() => {
    setCurrentWorkspace("other", "ws-other");
    return JSON.stringify(result);
  });
  await expect(organizeDocs({ ...request, source: url })).rejects.toThrow();
  expect(api.createDoc).not.toHaveBeenCalled();
  expect(store.saveMarkdown).not.toHaveBeenCalled();
});
