import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { BrowserWindow, type AuthInfo, type AuthenticationResponseDetails } from "electron";
import { readServiceLogin } from "./server-links";

function inDirectory(root: URL, raw: string) {
  if (!URL.canParse(raw)) return false;
  const target = new URL(raw);
  return target.origin === root.origin && !target.username && !target.password &&
    target.pathname.startsWith(root.pathname) && !/%2f|%5c/i.test(target.pathname);
}

export function acceptsLogin(root: URL, request: AuthenticationResponseDetails, auth: AuthInfo) {
  return request.firstAuthAttempt && request.isRequestForNavigation && request.url === root.href &&
    !auth.isProxy && auth.scheme.toLowerCase() === "basic" && auth.host === root.hostname &&
    auth.port === Number(root.port || (root.protocol === "https:" ? 443 : 80));
}

export async function openZoteroWebDav(home = homedir()): Promise<void> {
  const login = await readServiceLogin(home, "Zotero WebDAV").catch(() => {
    throw new Error("Check ~/.config/zotero-webdav/env, its private permissions and the URL in ~/.multica/servers.json.");
  });
  const { root } = login;
  // The directory has no Multica preload, persistent browser session or script access.
  const window = new BrowserWindow({
    title: "Zotero WebDAV", width: 960, height: 720, show: false,
    webPreferences: {
      partition: "zotero-dav-" + randomUUID(), sandbox: true, contextIsolation: true,
      nodeIntegration: false, webSecurity: true, javascript: false, devTools: false,
    },
  });
  const contents = window.webContents;
  const session = contents.session;
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  session.setPermissionCheckHandler(() => false);
  session.setPermissionRequestHandler((_sender, _permission, reply) => reply(false));
  session.webRequest.onBeforeRequest((request, reply) => {
    reply({ cancel: request.method !== "GET" || request.resourceType !== "mainFrame" ||
      !inDirectory(root, request.url) });
  });
  let status = 0;
  contents.on("did-navigate", (_event, _url, code) => { status = code; });
  contents.on("login", (event, request, auth, reply) => {
    event.preventDefault();
    if (acceptsLogin(root, request, auth)) reply(login.username, login.password);
    else reply();
  });
  window.once("closed", () => { void session.clearAuthCache(); });
  try {
    await window.loadURL(root.href);
    if (status !== 200) throw new Error("WebDAV unavailable");
    window.show();
  } catch {
    if (!window.isDestroyed()) window.destroy();
    throw new Error("Cannot open Zotero WebDAV. Check the server and saved login.");
  }
}
