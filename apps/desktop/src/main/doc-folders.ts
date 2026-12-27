import { randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { lstat, mkdir, open, readFile, readdir, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { app, dialog, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import {
  DOC_MAX_BYTES, docFile, docFolderSchema, docSegment, docText, readGitFolder,
  type FolderPage, type KnowledgeEntry, type LinkedDocFolder,
} from "@multica/core/docs/linked-folders";
import { knowledgeTopics, saveKnowledgeEntry } from "./doc-knowledge";
import { detectDocUpstream, docUpstreamId } from "./doc-folder-git";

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
  return readLocalFolder(folder.local, parts, entry);
}

async function readLocalFolder(local: string, parts: string[], entry: Stats): Promise<FolderPage> {
  if (!entry.isDirectory()) throw new Error("The local Docs path is not a directory.");
  const root = await realpath(local);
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
  const list = async (ws: string) => {
    const files = await readdir(directory(ws)).catch(error => { if (!missing(error)) throw error; return []; });
    return Promise.all(files.filter(f => f.endsWith(".json")).map(f => record(ws, f.slice(0, -5))));
  };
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
    const folder = docFolderSchema.omit({ id: true }).parse({ local, git });
    directory(ws);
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
      if (!git) {
        const detected = await detectDocUpstream(folder.local);
        if (!detected) return null;
        folder.git = detected;
      }
      if (picked === folder.local) picked = undefined;
    }
    const upstreamId = docUpstreamId(folder.git);
    // Keep links made before remote-based IDs working, including old tab URLs.
    const previous = (await list(ws)).find(f => docUpstreamId(f.git) === upstreamId);
    if (previous && (!folder.local || previous.local === folder.local)) return previous;
    const saved = docFolderSchema.parse({ ...folder, id: previous?.id ?? upstreamId });
    await mkdir(directory(ws), { recursive: true, mode: 0o700 });
    const target = recordPath(ws, saved.id);
    const temporary = target + "." + randomUUID() + ".tmp";
    await writeFile(temporary, JSON.stringify(saved), { mode: 0o600, flag: "wx" });
    try { await rename(temporary, target); }
    catch (error) { await unlink(temporary).catch(() => {}); throw error; }
    return saved;
  });
  ipcMain.handle("doc-folders:list", async (event, ws: string) => {
    mainWindow(event);
    return list(ws);
  });
  ipcMain.handle("doc-folders:read-local-file", async (event, ws: string, input: string) => {
    const win = mainWindow(event);
    if (typeof input !== "string" || input.length > 4096 || /\p{Cc}/u.test(input)) throw new Error("Invalid file path.");
    let path = input.trim();
    if (/^file:/i.test(path)) {
      const url = new URL(path);
      if (url.host || url.search || url.hash) throw new Error("Expected a local file URL.");
      path = fileURLToPath(url);
    }
    if (path.startsWith("~/") || path.startsWith("~\\")) path = join(homedir(), path.slice(2));
    if (!isAbsolute(path) || /^[\\/]{2}/.test(path) || /\p{Cc}/u.test(path) || !docFile(basename(path))) {
      throw new Error("Expected an absolute path to a supported local document.");
    }
    path = resolve(path);
    const name = basename(path);
    // A typed path must never become a Git request, even if the checkout disappeared.
    const grant = (await list(ws)).find(folder => {
      if (!folder.local) return false;
      const rel = relative(folder.local, path);
      return rel && !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
    });
    if (!grant) {
      const { response } = await dialog.showMessageBox(win, {
        message: "Read this file and send its text to the selected Docs agent?",
        detail: path, buttons: ["Allow once", "Cancel"], defaultId: 1, cancelId: 1,
      });
      if (response !== 0) return null;
    }
    const root = grant?.local ?? dirname(path);
    const parts = relative(root, path).split(sep);
    if (!parts.every(docSegment)) throw new Error("Invalid document path.");
    const page = await readLocalFolder(root, parts, await lstat(root));
    if (!("text" in page)) throw new Error("Expected a document.");
    return { name, text: page.text };
  });
  const knowledgeRoot = join(app.getPath("home"), "sourcecode", "Settings", "markdown");
  const knowledgeBase = async (ws: string) => {
    const folder = (await list(ws)).find(f => f.local === knowledgeRoot);
    return folder ? { folder, topics: await knowledgeTopics(knowledgeRoot) } : null;
  };
  ipcMain.handle("doc-folders:knowledge-base", async (event, ws: string) => {
    mainWindow(event);
    return knowledgeBase(ws);
  });
  let pending = Promise.resolve();
  ipcMain.handle("doc-folders:save-markdown", (event, ws: string, id: string, entry: KnowledgeEntry) => {
    mainWindow(event);
    // Serialize catalog updates across tabs and recheck the workspace grant at write time.
    const write = pending.then(async () => {
      const base = await knowledgeBase(ws);
      if (!base || base.folder.id !== id) throw new Error("Link your Settings/markdown folder in this workspace.");
      return saveKnowledgeEntry(knowledgeRoot, entry);
    });
    pending = write.then(() => undefined, () => undefined);
    return write;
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
