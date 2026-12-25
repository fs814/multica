import { defaultStorage } from "../platform/storage";
import { createWorkspaceAwareStorage, getCurrentWsId } from "../platform/workspace-storage";
import { docFolderSchema, gitFolder, readGitFolder, type DocFolderBridge } from "./linked-folders";

const storage = createWorkspaceAwareStorage(defaultStorage);
const key = "multica_doc_folders";
function checkWorkspace(ws: string) {
  if (!ws || ws !== getCurrentWsId()) throw new Error("Workspace changed. Reopen Docs.");
}

export const browserDocFolders: DocFolderBridge = {
  pick: async () => null,
  async list(ws) {
    checkWorkspace(ws);
    const data = await storage.getItem(key);
    return docFolderSchema.array().parse(JSON.parse(data ?? "[]"));
  },
  async add(ws, _local, git) {
    gitFolder(git);
    const saved = await browserDocFolders.list(ws);
    const folder = docFolderSchema.parse({ id: crypto.randomUUID(), local: "", git });
    checkWorkspace(ws);
    await storage.setItem(key, JSON.stringify([...saved, folder]));
    return folder;
  },
  async remove(ws, id) {
    const saved = await browserDocFolders.list(ws);
    checkWorkspace(ws);
    await storage.setItem(key, JSON.stringify(saved.filter(f => f.id !== id)));
  },
  async read(ws, id, parts) {
    const folder = (await browserDocFolders.list(ws)).find(f => f.id === id);
    if (!folder) throw new Error("Folder no longer linked.");
    return readGitFolder(folder.git, parts);
  },
};
