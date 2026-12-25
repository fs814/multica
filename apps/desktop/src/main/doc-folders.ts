import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readFile, readdir, realpath, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { app, dialog, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import {
  DOC_MAX_BYTES, docFile, docFolderSchema, docSegment, docText, gitFolder, readGitFolder,
  type FolderPage, type LinkedDocFolder,
} from "@multica/core/docs/linked-folders";

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

export async function readLinkedFolder(folder: LinkedDocFolder, parts: string[]): Promise<FolderPage> {
  if (!Array.isArray(parts) || parts.some(name => typeof name !== "string" || !docSegment(name))) {
    throw new Error("Invalid document path.");
  }
  // Only a missing root enables the remote. A missing file, an empty directory
  // or an access error inside a local tree must never trigger a network read.
  const entry = folder.local && await lstat(folder.local).catch(error => {
    if (!missing(error)) throw error;
    return null;
  });
  if (!entry) return readGitFolder(folder.git, parts);
  if (!entry.isDirectory()) throw new Error("The local Docs path is not a directory.");
  const root = await realpath(folder.local);
  let path = root;
  let info = entry;
  for (const name of parts) {
    path = join(path, name);
    info = await lstat(path);
    if (info.isSymbolicLink()) throw new Error("Symlinks cannot be opened in Docs.");
  }
  const rel = relative(root, await realpath(path));
  if (isAbsolute(rel) || rel === ".." || rel.startsWith(".." + sep)) throw new Error("Outside the linked folder.");
  if (info.isDirectory()) {
    const entries = (await readdir(path, { withFileTypes: true }))
      .filter(entry => entry.isDirectory() ? docSegment(entry.name) : entry.isFile() && docFile(entry.name))
      .map(entry => ({ name: entry.name, directory: entry.isDirectory() }));
    return { source: "local", entries };
  }
  if (!info.isFile() || !docFile(parts.at(-1) ?? "")) throw new Error("Unsupported document.");
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const current = await file.stat();
    if (!current.isFile() || current.size > DOC_MAX_BYTES) throw new Error("The document limit is 1 MiB.");
    const buffer = Buffer.alloc(current.size);
    const { bytesRead } = await file.read(buffer);
    return { source: "local", text: docText(buffer.subarray(0, bytesRead)) };
  } finally {
    await file.close();
  }
}

export function setupDocFolders(windowGetter: () => BrowserWindow | null) {
  const mainWindow = (event: IpcMainInvokeEvent) => {
    const win = windowGetter();
    if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) {
      throw new Error("Linked folders require the main Desktop window.");
    }
    return win;
  };
  const directory = (ws: string) => {
    if (typeof ws !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(ws)) throw new Error("Invalid workspace.");
    return join(app.getPath("userData"), "doc-folders", ws);
  };
  const recordPath = (ws: string, id: string) => join(directory(ws), docFolderSchema.shape.id.parse(id) + ".json");
  const record = async (ws: string, id: string) =>
    docFolderSchema.parse(JSON.parse(await readFile(recordPath(ws, id), "utf8")));
  // The renderer can request documents only by the ID of a saved mapping.
  // A native picker or an explicit confirmation grants the root, even if absent.
  let picked: string | undefined;
  ipcMain.handle("doc-folders:pick", async event => {
    const result = await dialog.showOpenDialog(mainWindow(event), { properties: ["openDirectory"] });
    picked = result.canceled ? undefined : result.filePaths[0];
    return picked ?? null;
  });
  ipcMain.handle("doc-folders:add", async (event, ws: string, local: string, git: string) => {
    const win = mainWindow(event);
    const folder = docFolderSchema.parse({ id: randomUUID(), local, git });
    gitFolder(git);
    if (local) {
      if (local.startsWith("~/")) local = join(homedir(), local.slice(2));
      if (!isAbsolute(local) || /\p{Cc}/u.test(local)) throw new Error("Enter an absolute local folder path.");
      folder.local = resolve(local);
      if (folder.local !== picked) {
        const { response } = await dialog.showMessageBox(win, {
          message: "Allow Multica Docs to read this folder when available?",
          detail: folder.local, buttons: ["Allow", "Cancel"], cancelId: 1, defaultId: 1,
        });
        if (response !== 0) return null;
      }
      picked = undefined;
    }
    await mkdir(directory(ws), { recursive: true, mode: 0o700 });
    await writeFile(recordPath(ws, folder.id), JSON.stringify(folder), { mode: 0o600, flag: "wx" });
    return folder;
  });
  ipcMain.handle("doc-folders:list", async (event, ws: string) => {
    mainWindow(event);
    const files = await readdir(directory(ws)).catch(error => { if (!missing(error)) throw error; return []; });
    return Promise.all(files.filter(f => f.endsWith(".json")).map(f => record(ws, f.slice(0, -5))));
  });
  ipcMain.handle("doc-folders:remove", (event, ws: string, id: string) => {
    mainWindow(event);
    return unlink(recordPath(ws, id));
  });
  ipcMain.handle("doc-folders:read", async (event, ws: string, id: string, parts: string[]) => {
    mainWindow(event);
    return readLinkedFolder(await record(ws, id), parts);
  });
}
