// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { acceptsLogin, openZoteroWebDav } from "./zotero-webdav";

vi.mock("electron", () => ({ BrowserWindow: vi.fn() }));

const root = new URL("https://files.example.org:8443/zotero/");
const request = { firstAuthAttempt: true, isRequestForNavigation: true, url: root.href, pid: 1 };
const auth = { isProxy: false, scheme: "basic", realm: "Test", host: root.hostname, port: 8443 };

it("answers only the first matching server challenge", () => {
  expect(acceptsLogin(root, request, auth)).toBe(true);
  for (const changes of [{ port: 80 }, { host: "other.example.org" }, { isProxy: true }, { scheme: "digest" }]) {
    expect(acceptsLogin(root, request, { ...auth, ...changes })).toBe(false);
  }
  for (const changes of [{ firstAuthAttempt: false }, { isRequestForNavigation: false },
    { url: root.origin + "/" }, { url: root.href.replace("https:", "http:") }]) {
    expect(acceptsLogin(root, { ...request, ...changes }, auth)).toBe(false);
  }
});

it("rejects a link that does not match the stored login before opening a window", async () => {
  const home = await mkdtemp(join(tmpdir(), "webdav-"));
  try {
    await mkdir(join(home, ".config/zotero-webdav"), { recursive: true });
    await mkdir(join(home, ".multica"));
    await writeFile(join(home, ".config/zotero-webdav/env"),
      "ZOTERO_DAV_USERNAME=test\nZOTERO_DAV_PASSWORD=fixture\nZOTERO_DAV_URL=" + root.href, { mode: 0o600 });
    await writeFile(join(home, ".multica/servers.json"), JSON.stringify([
      { name: "Zotero WebDAV", description: "Files", url: "https://other.example.org/zotero/" },
    ]));
    await expect(openZoteroWebDav(home)).rejects.toThrow(/^Check ~\/.config\/zotero-webdav\/env/);
    const { BrowserWindow } = await import("electron");
    expect(BrowserWindow).not.toHaveBeenCalled();
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
