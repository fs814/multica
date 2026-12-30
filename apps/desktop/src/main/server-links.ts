import { parseEnv } from "node:util";
import { open, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ServerLink } from "@multica/core/tools";

export async function readServerLinks(home = homedir()): Promise<ServerLink[]> {
  let text: string;
  try {
    text = await readFile(join(home, ".multica", "servers.json"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error("Cannot read ~/.multica/servers.json");
  }
  try {
    const links: unknown = JSON.parse(text);
    if (!Array.isArray(links)) throw new Error();
    return links.map(({ name, description, url }) => {
      if (typeof name !== "string" || !name.trim() || typeof description !== "string" ||
          typeof url !== "string") throw new Error();
      const target = new URL(url);
      if (!["http:", "https:"].includes(target.protocol) || target.username || target.password ||
          target.search || target.hash) throw new Error();
      // Never send arbitrary fields from the local file to the renderer.
      return { name: name.trim(), description, url: target.href };
    });
  } catch {
    throw new Error("Invalid ~/.multica/servers.json");
  }
}

// Called only in the main process. IPC exposes fixed actions, never paths or login values.
export async function readServiceLogin(home: string, name: "Zotero WebDAV" | "Miniflux") {
  const miniflux = name === "Miniflux";
  const file = await open(join(home, ".config", miniflux ? "miniflux/multica.env" : "zotero-webdav/env"), "r");
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 16384 ||
        (process.platform !== "win32" && (stat.uid !== process.getuid?.() || (stat.mode & 0o077)))) {
      throw new Error("Expected a private login file");
    }
    const env = parseEnv(await file.readFile("utf8"));
    const username = miniflux ? env.MINIFLUX_ADMIN_USERNAME : env.ZOTERO_DAV_USERNAME;
    const password = miniflux ? env.MINIFLUX_ADMIN_PASSWORD : env.ZOTERO_DAV_PASSWORD;
    const url = miniflux ? env.MINIFLUX_URL : env.ZOTERO_DAV_URL;
    if (!username || !password || !url) throw new Error("Missing login settings");
    const root = new URL(url);
    const links = (await readServerLinks(home)).filter(link => link.name === name);
    if (links.length !== 1 || links[0]?.url !== root.href ||
        (miniflux ? root.pathname !== "/" : !root.pathname.endsWith("/"))) {
      throw new Error("Service address mismatch");
    }
    return { root, username, password };
  } finally {
    await file.close();
  }
}
