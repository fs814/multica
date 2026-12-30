import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { BrowserWindow, session, type Session } from "electron";
import { isSafeExternalHttpUrl, openExternalSafely } from "./external-url";
import { readServiceLogin } from "./server-links";

interface Login {
  root: URL;
  username: string;
  password: string;
}

// During login, only same-origin reads and one POST to the fixed form endpoint are allowed.
// A 307 or 308 must never forward the password to another endpoint.
export function loginGuard(root: URL) {
  const endpoint = new URL("/login", root).href;
  let submitted = false;
  return (method: string, url: string) => {
    if (method === "GET") return URL.canParse(url) && new URL(url).origin === root.origin;
    if (method !== "POST" || submitted || url !== endpoint) return false;
    submitted = true;
    return true;
  };
}

export async function signIn(reader: Session, { root, username, password }: Login) {
  const allow = loginGuard(root);
  reader.webRequest.onBeforeRequest((request, reply) => {
    reply({ cancel: !allow(request.method, request.url) });
  });
  try {
    const form = await reader.fetch(root.href, {
      credentials: "include", redirect: "error", signal: AbortSignal.timeout(15000),
    });
    if (!form.ok) throw new Error("Miniflux unavailable");
    const html = await form.text();
    const input = html.match(/<input\b[^>]*\bname=["']csrf["'][^>]*>/i)?.[0];
    const csrf = input?.match(/\bvalue=["']([^"']+)["']/i)?.[1];
    if (!csrf) throw new Error("Missing Miniflux login form");
    const result = await reader.fetch(new URL("/login", root).href, {
      method: "POST", credentials: "include", signal: AbortSignal.timeout(15000),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ csrf, username, password, redirect_url: "/unread" }).toString(),
    });
    if (!result.ok || !(await result.text()).includes("/logout")) throw new Error("Miniflux login failed");
  } finally {
    reader.webRequest.onBeforeRequest(null);
  }
}

export async function openMiniflux(home = homedir()): Promise<void> {
  const login = await readServiceLogin(home, "Miniflux").catch(() => {
    throw new Error("Check ~/.config/miniflux/multica.env, its private permissions and the Miniflux URL.");
  });
  const { root } = login;
  const reader = session.fromPartition("miniflux-" + randomUUID(), { cache: false });
  reader.setPermissionCheckHandler(() => false);
  reader.setPermissionRequestHandler((_sender, _permission, reply) => reply(false));
  let window: BrowserWindow | undefined;
  try {
    await signIn(reader, login);
    window = new BrowserWindow({
      title: "Miniflux", width: 1100, height: 800, show: false,
      webPreferences: {
        session: reader, sandbox: true, contextIsolation: true, nodeIntegration: false,
        webSecurity: true, webviewTag: false, devTools: false,
      },
    });
    const contents = window.webContents;
    const sameSite = (url: string) => URL.canParse(url) && new URL(url).origin === root.origin;
    contents.setWindowOpenHandler(({ url }) => {
      if (isSafeExternalHttpUrl(url)) void openExternalSafely(url);
      return { action: "deny" };
    });
    contents.on("will-navigate", (event, url) => {
      if (sameSite(url)) return;
      event.preventDefault();
      if (isSafeExternalHttpUrl(url)) void openExternalSafely(url);
    });
    contents.on("will-redirect", (event, url) => {
      if (!sameSite(url)) event.preventDefault();
    });
    window.once("closed", () => { void reader.clearStorageData(); });
    await window.loadURL(new URL("/unread", root).href);
    if (new URL(contents.getURL()).pathname !== "/unread") throw new Error("Miniflux session unavailable");
    window.show();
  } catch {
    if (window && !window.isDestroyed()) window.destroy();
    else await reader.clearStorageData();
    throw new Error("Could not sign in to Miniflux. Check the server and saved login.");
  }
}
