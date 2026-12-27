// @vitest-environment node
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BrowserWindow } from "electron";
import { readLinkedFolder, setupDocFolders } from "./doc-folders";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(), data: vi.fn(), pick: vi.fn(), confirm: vi.fn(),
}));
vi.mock("electron", () => ({
  app: { getPath: mocks.data },
  ipcMain: { handle: (name: string, handler: (...args: unknown[]) => unknown) => mocks.handlers.set(name, handler) },
  dialog: { showOpenDialog: mocks.pick, showMessageBox: mocks.confirm },
}));

let dir: string;
const fetchMock = vi.fn();
const folder = { id: crypto.randomUUID(), local: "", git: "https://github.com/org/repo/tree/main/docs" };
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "docs-test-"));
  folder.local = join(dir, "local");
  vi.stubGlobal("fetch", fetchMock.mockReset());
  mocks.data.mockReturnValue(dir);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(dir, { recursive: true, force: true });
});

it("switches from Git to local when the root appears, even if the new directory is empty", async () => {
  fetchMock.mockResolvedValueOnce(Response.json([{ type: "file", name: "Git.md" }]));
  expect(await readLinkedFolder(folder, [])).toMatchObject({ source: "github.com", entries: [{ name: "Git.md" }] });
  await mkdir(folder.local);
  expect(await readLinkedFolder(folder, [])).toEqual({ source: "local", entries: [] });
  await writeFile(join(folder.local, "local.md"), "# Local");
  expect(await readLinkedFolder(folder, ["local.md"])).toEqual({ source: "local", text: "# Local" });
  await expect(readLinkedFolder(folder, ["Git.md"])).rejects.toThrow();
  expect(fetchMock).toHaveBeenCalledOnce();
});

it("does not fall back on invalid paths or expose symlinks, binary files or hidden directories", async () => {
  await mkdir(folder.local);
  await mkdir(join(folder.local, ".git"));
  await writeFile(join(dir, "outside.md"), "private");
  await symlink(join(dir, "outside.md"), join(folder.local, "link.md"));
  await writeFile(join(folder.local, "test.txt"), Buffer.from([0, 1, 2]));
  expect(await readLinkedFolder(folder, [])).toEqual({ source: "local", entries: [{ name: "test.txt", directory: false }] });
  for (const path of [["..", "outside.md"], ["link.md"], ["test.txt"], [".git"], ["/etc"], ["test/child"]]) {
    await expect(readLinkedFolder(folder, path)).rejects.toThrow();
  }
  await expect(readLinkedFolder({ ...folder, local: join(dir, "outside.md") }, [])).rejects.toThrow("not a directory");
  expect(fetchMock).not.toHaveBeenCalled();
});

it("automatically binds a moved checkout to the same record and keeps the local path on Git-only adds", async () => {
  const webContents = { mainFrame: {} };
  setupDocFolders(() => ({ webContents }) as BrowserWindow);
  const event = { sender: webContents, senderFrame: webContents.mainFrame };
  const call = (name: string, ...args: unknown[]) => mocks.handlers.get("doc-folders:" + name)!(event, ...args);
  const git = "https://gitee.com/org/manual";
  const original = await call("add", "ws", "", git) as typeof folder;
  for (const checkout of ["clone", "other"]) {
    const path = join(dir, checkout);
    await mkdir(path);
    execFileSync("git", ["-C", path, "init", "-q"]);
    execFileSync("git", ["-C", path, "remote", "add", "origin", "git@gitee.com:org/manual.git"]);
    mocks.pick.mockResolvedValueOnce({ filePaths: [path] });
    await call("pick");
    const expected = { id: original.id, local: path, git };
    expect(await call("add", "ws", path, "")).toEqual(expected);
    expect(await call("add", "ws", "", git)).toEqual(expected);
    expect(await call("list", "ws")).toEqual([expected]);
  }
  expect(fetchMock).not.toHaveBeenCalled();
});

it("reads pasted paths within grants and requires one-time approval outside them", async () => {
  await mkdir(folder.local);
  const inside = join(folder.local, "one file.md");
  const outside = join(dir, "other.txt");
  await writeFile(inside, "inside");
  await writeFile(outside, "outside");
  await symlink(outside, join(folder.local, "alias.md"));
  const webContents = { mainFrame: {} };
  const event = { sender: webContents, senderFrame: webContents.mainFrame };
  setupDocFolders(() => ({ webContents }) as BrowserWindow);
  const call = (name: string, ...args: unknown[]) => mocks.handlers.get("doc-folders:" + name)!(event, ...args);
  mocks.pick.mockResolvedValueOnce({ filePaths: [folder.local] });
  await call("pick");
  await call("add", "ws", folder.local, folder.git);
  mocks.confirm.mockClear();
  const read = (input: string) => call("read-local-file", "ws", input);
  expect(await read(pathToFileURL(inside).href)).toEqual({ name: "one file.md", text: "inside" });
  await expect(read(join(folder.local, "alias.md"))).rejects.toThrow();
  await expect(read(join(folder.local, "missing.md"))).rejects.toThrow();
  await expect(read("file://example.org/one.md")).rejects.toThrow();
  await expect(read("../other.txt")).rejects.toThrow();
  await expect(mocks.handlers.get("doc-folders:read-local-file")!({}, "ws", inside)).rejects.toThrow("main Desktop");
  expect(mocks.confirm).not.toHaveBeenCalled();
  mocks.confirm.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 0 });
  expect(await call("read-local-file", "other", inside)).toBeNull();
  expect(await read(outside)).toEqual({ name: "other.txt", text: "outside" });
  expect(mocks.confirm).toHaveBeenCalledTimes(2);
  expect(fetchMock).not.toHaveBeenCalled();
});

it("saves only granted directories per workspace and unlinks without deleting the user's files", async () => {
  await mkdir(folder.local);
  await writeFile(join(folder.local, "notes.org"), "local");
  const webContents = { mainFrame: {} };
  const event = { sender: webContents, senderFrame: webContents.mainFrame };
  setupDocFolders(() => ({ webContents }) as BrowserWindow);
  const call = (name: string, ...args: unknown[]) => mocks.handlers.get("doc-folders:" + name)!(event, ...args);
  await expect(mocks.handlers.get("doc-folders:list")!({}, "ws")).rejects.toThrow("main Desktop");
  mocks.confirm.mockResolvedValueOnce({ response: 1 });
  expect(await call("add", "ws", folder.local, folder.git)).toBeNull();
  mocks.pick.mockResolvedValueOnce({ filePaths: [folder.local] });
  await call("pick");
  const saved = await call("add", "ws", folder.local, folder.git) as typeof folder;
  expect(await call("list", "ws")).toEqual([saved]);
  expect(await call("list", "other")).toEqual([]);
  await expect(call("read", "other", saved.id, [])).rejects.toThrow();
  await expect(call("read", "ws", "../other", [])).rejects.toThrow();
  expect(await call("knowledge-base", "ws")).toBeNull();
  await expect(call("save-markdown", "ws", saved.id, { title: "Document", section: "inbox", content: "Test" })).rejects.toThrow();
  await call("remove", "ws", saved.id);
  expect(await call("list", "ws")).toEqual([]);
  expect(await readLinkedFolder(folder, ["notes.org"])).toMatchObject({ text: "local" });
});

it("writes only to the workspace grant for Settings/markdown and refreshes the catalog", async () => {
  const root = join(dir, "sourcecode", "Settings", "markdown");
  await mkdir(join(root, "inbox"), { recursive: true });
  await mkdir(join(root, "ai"));
  await writeFile(join(root, ".multica-docs.json"), JSON.stringify([
    { id: "ai", title: "AI", folders: ["ai"] }, { id: "inbox", title: "Inbox", folders: ["inbox"] },
  ]));
  const webContents = { mainFrame: {} };
  const event = { sender: webContents, senderFrame: webContents.mainFrame };
  setupDocFolders(() => ({ webContents }) as BrowserWindow);
  const call = (name: string, ...args: unknown[]) => mocks.handlers.get("doc-folders:" + name)!(event, ...args);
  mocks.pick.mockResolvedValueOnce({ filePaths: [root] });
  await call("pick");
  const saved = await call("add", "ws", root, folder.git) as typeof folder;
  expect(await call("knowledge-base", "ws")).toEqual({ folder: saved, topics: ["ai", "inbox"] });
  const save = (section: string, content = "Notes") => call("save-markdown", "ws", saved.id, { title: "My Guide", section, content });
  await expect(save("../outside")).rejects.toThrow();
  await expect(call("save-markdown", "other", saved.id, {})).rejects.toThrow();
  expect(await save("ai")).toBe("ai/my-guide.md");
  expect(await save("ai")).toBe("ai/my-guide.md");
  expect(await save("ai", "New")).toBe("ai/my-guide-2.md");
  expect(await readLinkedFolder(saved, ["ai", "my-guide.md"])).toMatchObject({ text: "Notes" });
  expect(await readLinkedFolder(saved, ["catalog", "ai.md"])).toMatchObject({ text: expect.stringContaining("../ai/my-guide-2.md") });
  await call("remove", "ws", saved.id);
  await expect(save("ai")).rejects.toThrow();
});
