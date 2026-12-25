// @vitest-environment node
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  await call("remove", "ws", saved.id);
  expect(await call("list", "ws")).toEqual([]);
  expect(await readLinkedFolder(folder, ["notes.org"])).toMatchObject({ text: "local" });
});
