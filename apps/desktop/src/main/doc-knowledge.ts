import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { docFile, docSegment, DOC_MAX_BYTES, knowledgeEntrySchema, knowledgeLayoutSchema, type KnowledgeEntry } from "@multica/core/docs/linked-folders";

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
const marker = (body: string) => "<!-- Multica catalog " + createHash("sha256").update(body).digest("hex") + " -->\n";
const encode = (path: string) => path.split("/").map(encodeURIComponent).join("/");
const label = (name: string) => name.replace(/[\\`*_[\]<>|]/g, "\\$&");

async function directory(path: string) {
  if (!(await lstat(path)).isDirectory()) throw new Error("Expected a local knowledge base directory.");
}

async function configuration(root: string) {
  await directory(root);
  const path = join(root, ".multica-docs.json");
  const info = await lstat(path);
  if (!info.isFile() || info.size > 65536) throw new Error("Invalid knowledge base configuration.");
  const groups = knowledgeLayoutSchema.parse(JSON.parse(await readFile(path, "utf8")));
  const folders = groups.flatMap(g => g.folders);
  if (new Set(folders).size !== folders.length || new Set(groups.map(g => g.id)).size !== groups.length ||
      !folders.includes("inbox") || folders.includes("catalog")) throw new Error("Invalid knowledge base categories.");
  return groups;
}

export async function knowledgeTopics(root: string) {
  const groups = await configuration(root);
  const existing = await readdir(root, { withFileTypes: true });
  const dirs = new Set(existing.filter(e => e.isDirectory()).map(e => e.name));
  return groups.flatMap(g => g.folders).filter(f => f !== "passwd" && dirs.has(f));
}

// A generated page is replaceable only while its original content is intact.
async function publish(file: string, body: string) {
  const data = marker(body) + body;
  if (Buffer.byteLength(data) > DOC_MAX_BYTES) throw new Error("Catalog exceeds the document size limit.");
  const existing = await lstat(file).catch(error => { if (!missing(error)) throw error; });
  if (!existing) return writeFile(file, data, { flag: "wx", mode: 0o600 });
  if (!existing.isFile() || existing.size > DOC_MAX_BYTES) throw new Error("Invalid catalog path.");
  const previous = await readFile(file, "utf8");
  if (previous === data) return;
  const content = previous.slice(previous.indexOf("\n") + 1);
  if (previous !== marker(content) + content) throw new Error("Preserved edited catalog page " + file);
  const temp = file + "." + randomUUID() + ".tmp";
  await writeFile(temp, data, { flag: "wx", mode: 0o600 });
  await rename(temp, file);
}

export async function refreshCatalog(root: string) {
  const groups = await configuration(root);
  const catalog = join(root, "catalog");
  await mkdir(catalog, { recursive: true });
  await directory(catalog);
  const buckets = new Map<string, string[]>();
  const queue = [""];
  let total = 0;
  let hasTopics = false;
  for (const parent of queue) {
    const entries = await readdir(join(root, parent), { withFileTypes: true });
    for (const e of entries) {
      if (!docSegment(e.name)) continue;
      const path = parent ? parent + "/" + e.name : e.name;
      if (e.isDirectory() && path !== "catalog") queue.push(path);
      if (!e.isFile() || !docFile(e.name) || path === "README.md") continue;
      if (path === "Topics.md") { hasTopics = true; continue; }
      const topic = parent ? parent.split("/")[0]! : "";
      const items = buckets.get(topic) ?? [];
      items.push(path);
      buckets.set(topic, items);
      total++;
    }
  }
  const home = ["# Knowledge base", "", total + " documents · " + groups.length + " collections", "",
    "Open a collection to browse its files. New imports are filed by topic. Check [Inbox](catalog/inbox.md) for notes that need a more specific home.", ""];
  if (hasTopics) home.push("[Agent topic index](Topics.md)", "");
  for (const group of groups) {
    const body = ["# " + group.title, "", "[Knowledge base](../README.md)", ""];
    const sections = group.folders.filter(f => buckets.has(f));
    if (group.folders.includes("inbox")) {
      const assigned = new Set(groups.flatMap(g => g.folders));
      sections.push(...Array.from(buckets.keys()).filter(f => !assigned.has(f)).sort());
    }
    let count = 0;
    for (const section of sections) {
      const paths = buckets.get(section)!.sort();
      count += paths.length;
      body.push("## " + label(section || "Root") + " · " + paths.length, "");
      for (const path of paths) {
        const display = section ? path.slice(section.length + 1) : path;
        body.push("- [" + label(display) + "](<../" + encode(path) + ">)");
      }
      body.push("");
    }
    if (!count) body.push("No documents yet.", "");
    await publish(join(catalog, group.id + ".md"), body.join("\n"));
    home.push("## [" + group.title + "](catalog/" + group.id + ".md) · " + count, "",
      sections.map(s => label(s || "Root")).join(" · ") || "No documents yet.", "");
  }
  await publish(join(root, "README.md"), home.join("\n"));
  return total;
}

export async function saveKnowledgeEntry(root: string, entry: KnowledgeEntry) {
  const { section, title, content } = knowledgeEntrySchema.parse(entry);
  if (Buffer.byteLength(content) > DOC_MAX_BYTES) throw new Error("The document limit is 1 MiB.");
  const topics = await knowledgeTopics(root);
  let filename = "Topics.md";
  if (section === null) {
    await publish(join(root, filename), content);
  } else {
    if (!topics.includes(section)) throw new Error("Unknown knowledge base folder.");
    const dir = join(root, section);
    await directory(dir);
    const slug = Array.from(title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-")).slice(0, 48).join("").replace(/^-|-$/g, "") || "note";
    // A rerun of the same import reuses the file. Different notes sharing a title are preserved.
    for (let i = 1; ; i++) {
      filename = section + "/" + slug + (i === 1 ? "" : "-" + i) + ".md";
      const path = join(root, filename);
      try { await writeFile(path, content, { flag: "wx", mode: 0o600 }); break; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const info = await lstat(path);
        if (info.isFile() && info.size === Buffer.byteLength(content) && await readFile(path, "utf8") === content) break;
      }
    }
  }
  await refreshCatalog(root);
  return filename;
}
