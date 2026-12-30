import { app, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { LocalToolsRunner } from "./local-tools-runner";
import { openMiniflux } from "./miniflux";
import { openZoteroWebDav } from "./zotero-webdav";
import { readServerLinks } from "./server-links";
import { GithubRunner } from "./github-repositories";
import { JenkinsRunner } from "./jenkins-runner";

export function setupLocalTools(windowGetter: () => BrowserWindow | null): void {
  const runners = new Map<string, LocalToolsRunner>([["local-tools", new LocalToolsRunner()]]);
  if (process.platform === "darwin") runners.set("local-servers", new JenkinsRunner());
  function requireMainRenderer(event: IpcMainInvokeEvent) {
    const main = windowGetter()?.webContents;
    if (!main || event.sender !== main || event.senderFrame !== main.mainFrame) {
      throw new Error("Tools requires the main Desktop window");
    }
  }
  ipcMain.handle("local-servers:open-miniflux", (event) => {
    requireMainRenderer(event);
    return openMiniflux();
  });
  ipcMain.handle("local-servers:open-zotero", (event) => {
    requireMainRenderer(event);
    return openZoteroWebDav();
  });
  ipcMain.handle("local-servers:links", (event) => {
    requireMainRenderer(event);
    return readServerLinks();
  });
  const github = new GithubRunner();
  ipcMain.handle("local-github:list", event => { requireMainRenderer(event); return github.list(); });
  ipcMain.handle("local-github:branches", (event, name, upstream) => { requireMainRenderer(event); return github.branches(name, upstream); });
  ipcMain.handle("local-github:review", (event, name, branch) => { requireMainRenderer(event); return github.review(name, branch); });
  ipcMain.handle("local-github:conflict-input", (event, name, branch, head, file) => {
    requireMainRenderer(event);
    return github.conflictInput(name, branch, head, file);
  });
  ipcMain.handle("local-github:apply-conflict", (event, name, branch, head, edit) => {
    requireMainRenderer(event);
    return github.applyConflict(name, branch, head, edit);
  });
  ipcMain.handle("local-github:merge-state", (event, name) => { requireMainRenderer(event); return github.mergeState(name); });
  ipcMain.handle("local-github:start", (event, name, action, branch, task, revision) => {
    requireMainRenderer(event);
    return github.start(name, action, branch, task, revision);
  });
  ipcMain.handle("local-github:runs", event => { requireMainRenderer(event); return github.runs(); });
  ipcMain.handle("local-github:output", (event, id) => { requireMainRenderer(event); return github.output(id); });
  ipcMain.handle("local-github:stop", (event, id) => { requireMainRenderer(event); return github.stop(id); });
  for (const [channel, runner] of runners) {
    ipcMain.handle(`${channel}:catalog`, (event) => { requireMainRenderer(event); return runner.catalog(); });
    ipcMain.handle(`${channel}:runs`, (event) => { requireMainRenderer(event); return runner.runs(); });
    ipcMain.handle(`${channel}:run`, (event, path: string) => { requireMainRenderer(event); return runner.run(path); });
    ipcMain.handle(`${channel}:output`, (event, id: string) => { requireMainRenderer(event); return runner.output(id); });
    ipcMain.handle(`${channel}:stop`, (event, id: string) => { requireMainRenderer(event); return runner.stop(id); });
  }
  let shuttingDown = false;
  let stopped = false;
  app.on("before-quit", (event) => {
    if (stopped) return;
    event.preventDefault();
    if (shuttingDown) return;
    shuttingDown = true;
    void Promise.all([...runners.values(), github].map(runner => runner.stopAll())).then(() => {
      stopped = true;
      app.quit();
    }).catch((error: unknown) => {
      shuttingDown = false;
      console.error("Unable to stop local Tools scripts before quitting", error);
    });
  });
}
