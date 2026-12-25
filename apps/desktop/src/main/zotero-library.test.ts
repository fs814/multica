// @vitest-environment node
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveRoots, rootPatterns, ZoteroLibrary, ZoteroLocalClient } from "./zotero-library";

it("joins paged attachments to parents and restricts opening to listed local PDFs", async () => {
  const pdf = { key: "ABCD1234", data: { itemType: "attachment", parentItem: "PARENT12", filename: "test file.PDF" } };
  const url = "http://127.0.0.1:23119";
  const fetchImpl = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json([pdf], { headers: { "Total-Results": "5" } }))
    .mockResolvedValueOnce(Response.json([
      { key: "PARENT12", data: { itemType: "book", title: "Guide", creators: [{ name: "Example" }], collections: ["CHILD123"] } },
      { key: "NOTES123", data: { itemType: "attachment", filename: "file.txt" } },
      { key: "TRASH123", data: { ...pdf.data, deleted: 1 } },
      { key: "URL12345", data: { ...pdf.data, linkMode: "linked_url" } },
    ], { headers: { "Total-Results": "5" } }))
    .mockResolvedValueOnce(Response.json([
      { key: "ROOT1234", data: { name: "Books" } },
      { key: "CHILD123", data: { name: "Systems", parentCollection: "ROOT1234" } },
    ]))
    .mockResolvedValueOnce(new Response("https://example.org/test.pdf"))
    .mockResolvedValueOnce(new Response("file:///tmp/test%20file.PDF"));
  const client = new ZoteroLocalClient(url, "unused", fetchImpl);
  await expect(client.pdfPath(pdf.key)).rejects.toThrow("Unknown PDF");
  expect(await client.attachments()).toEqual([
    { key: pdf.key, title: "Guide", filename: "test file.PDF", authors: "Example", collections: ["Books/Systems"], pdf: true },
    expect.objectContaining({ key: "NOTES123", pdf: false }),
  ]);
  expect(fetchImpl.mock.calls[1]?.[0]).toContain("start=1");
  await expect(client.pdfPath("/tmp/test.pdf")).rejects.toThrow("Unknown PDF");
  await expect(client.pdfPath("NOTES123")).rejects.toThrow("Unknown PDF");
  await expect(client.pdfPath(pdf.key)).rejects.toThrow("local file");
  await expect(client.pdfPath(pdf.key)).resolves.toMatch(/test file\.PDF$/);
  expect(fetchImpl.mock.calls[4]?.[0]).toBe(url + "/api/users/0/items/ABCD1234/file/view/url");
  expect(fetchImpl.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
});

/** Just enough of Zotero's local API v3 for list -> import -> verify. */
function fakeZotero() {
  const state = {
    collections: new Map<string, { name: string; parentCollection: string | false }>([["AAAAAAAA", { name: "Papers", parentCollection: false }]]),
    items: new Map<string, Record<string, unknown>>(),
    uploads: new Map<string, { md5: string; multipart: boolean; data?: Buffer }>(),
    requests: [] as string[],
    enabled: true,
    remember: true,
    failUploads: false,
  };
  const body = (req: IncomingMessage) => new Promise<Buffer>((resolve) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c)).on("end", () => resolve(Buffer.concat(chunks)));
  });
  const send = (res: ServerResponse, code: number, payload: unknown = "") => {
    res.writeHead(code, { "Content-Type": "application/json", "Zotero-Server-ID": "srv1" });
    res.end(typeof payload === "string" ? payload : JSON.stringify(payload));
  };
  let n = 0;
  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://x");
    const path = url.pathname;
    state.requests.push(path);
    const data = await body(req);
    if (!state.enabled) return send(res, 403, "Local API is not enabled");
    if (req.method === "GET" && path === "/api/") return send(res, 200, "ok");
    if (req.method === "GET" && path === "/api/users/0/collections") {
      return send(res, 200, [...state.collections].map(([key, d]) => ({ key, data: d })));
    }
    if (req.method === "GET" && path.startsWith("/api/users/0/items/")) {
      const item = state.items.get(path.split("/").pop()!);
      return item ? send(res, 200, { data: item }) : send(res, 404);
    }
    if (path === "/api/local/authorize") {
      if (req.headers["zotero-server-id"] !== "srv1") return send(res, 428, "Zotero-Server-ID not provided");
      return send(res, 200, { key: "LOCALKEY", remember: state.remember });
    }
    if (path === "/api/local/uploads/missing") return send(res, 500, "Upload failed: undefined");
    if (path.startsWith("/api/local/uploads/")) {
      const up = state.uploads.get(path.split("/").pop()!)!;
      const type = req.headers["content-type"] ?? "";
      if (up.multipart !== type.startsWith("multipart/form-data")) return send(res, 400, "wrong upload form");
      if (up.multipart) {
        // Same parsing as Zotero's _decodeMultipartData: split on the boundary, body after the blank line.
        const boundary = `--${/boundary=(\S+)/.exec(type)![1]}`;
        const text = data.toString("latin1");
        const field = text.split(boundary).slice(1, -1).find((f) => f.includes('name="file"'))!;
        up.data = Buffer.from(field.slice(field.indexOf("\r\n\r\n") + 4).replace(/\r\n$/, ""), "latin1");
      } else {
        up.data = data;
      }
      return send(res, 201);
    }
    if (req.headers["zotero-api-key"] !== "LOCALKEY") return send(res, 401, "bad key");
    if (req.method === "DELETE" && path.startsWith("/api/users/0/items/")) {
      if (!req.headers["if-unmodified-since-version"]) return send(res, 428, "If-Unmodified-Since-Version not provided");
      state.items.delete(path.split("/").pop()!);
      return send(res, 204);
    }
    if (req.headers["zotero-server-id"] !== "srv1") return send(res, 428, "no server id");
    if (path === "/api/users/0/collections") {
      const key = `C${String(++n).padStart(7, "0")}`;
      state.collections.set(key, JSON.parse(data.toString())[0]);
      return send(res, 200, { success: { 0: key } });
    }
    if (path === "/api/users/0/items") {
      const key = `I${String(++n).padStart(7, "0")}`;
      state.items.set(key, JSON.parse(data.toString())[0]);
      return send(res, 200, { success: { 0: key } });
    }
    if (path.endsWith("/file")) {
      const key = path.split("/").at(-2)!;
      const form = new URLSearchParams(data.toString());
      const uploadKey = form.get("upload");
      if (uploadKey) {
        const up = state.uploads.get(uploadKey)!;
        expect(createHash("md5").update(up.data!).digest("hex")).toBe(up.md5);
        state.items.get(key)!.md5 = up.md5;
        return send(res, 204);
      }
      const uk = `u${++n}`;
      const multipart = form.get("params") === "1";
      state.uploads.set(uk, { md5: form.get("md5")!, multipart });
      if (state.failUploads) return send(res, 200, { url: `http://${req.headers.host}/api/local/uploads/missing`, uploadKey: uk });
      const url = `http://${req.headers.host}/api/local/uploads/${uk}`;
      return send(res, 200, multipart ? { url, uploadKey: uk, params: { key: form.get("md5") } }
        : { url, uploadKey: uk, contentType: "application/octet-stream", prefix: "", suffix: "" });
    }
    send(res, 404);
  });
  return { server, state };
}

let tmp: string;
let zotero: ReturnType<typeof fakeZotero>;
let baseUrl: string;

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "zotero-lib-"));
  zotero = fakeZotero();
  await new Promise<void>((r) => zotero.server.listen(0, "127.0.0.1", r));
  baseUrl = `http://127.0.0.1:${(zotero.server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  await new Promise<void>((r) => zotero.server.close(() => r()));
  await rm(tmp, { recursive: true, force: true });
});

async function put(path: string, text: string) {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, text);
}

async function setupHome() {
  const home = join(tmp, "home");
  const wecom = join(home, "Library/Containers/com.tencent.WeWorkMac/Data/Documents/Profiles/PROFILE1/Caches/Files");
  await put(join(wecom, "2025-03/abc/paper.pdf"), "%PDF paper");
  await put(join(wecom, "2025-03/abc/notes.zip"), "zip");
  await put(join(home, "Downloads/deck.pptx"), "pptx bytes");
  await put(join(home, "Downloads/sub/deeper/deepest/too-deep.pdf"), "x");
  await put(join(home, "Downloads/Some.app/Contents/readme.pdf"), "x");
  await put(join(home, "Downloads/~$lock.docx"), "x");
  return home;
}

function makeLibrary(home: string, trash = vi.fn(async () => {}), limits?: { multipartFrom: number; max: number }) {
  return new ZoteroLibrary({
    platform: "darwin", home, env: {}, baseUrl, trash, limits,
    stateFile: join(tmp, "state.json"), keyFile: join(home, ".chat-files-mcp/zotero.json"),
  });
}

describe("Zotero library", () => {
  it("finds WeCom and Downloads documents, skipping bundles, lock files, other types and deep folders", async () => {
    const home = await setupHome();
    const catalog = await makeLibrary(home).list();
    expect(catalog.roots.map((r) => [r.source, r.account])).toEqual([["wecom", "PROFILE1"], ["downloads", ""]]);
    expect(catalog.files.map((f) => [f.source, f.name, f.month]).sort()).toEqual([
      ["downloads", "deck.pptx", expect.stringMatching(/^\d{4}-\d\d$/)],
      ["wecom", "paper.pdf", "2025-03"],
    ]);
  });

  it("reads extra roots from CHAT_FILES_ROOTS with * segments", async () => {
    await put(join(tmp, "D/xwechat_files/wxid_1/msg/file/2026-01/a.pdf"), "a");
    const patterns = rootPatterns("linux", join(tmp, "nohome"), { CHAT_FILES_ROOTS: `wechat=${tmp}/D/xwechat_files/*/msg/file:junk=/x` });
    const roots = await resolveRoots(patterns);
    expect(roots.map((r) => [r.source, r.account])).toEqual([["wechat", "wxid_1"]]);
  });

  it("reports Zotero state: disabled, needs a key, ready after authorize", async () => {
    const home = await setupHome();
    zotero.state.enabled = false;
    expect((await makeLibrary(home).client.status()).state).toBe("disabled");
    zotero.state.enabled = true;
    const lib = makeLibrary(home);
    expect((await lib.client.status()).state).toBe("needs_key");
    await lib.client.authorize();
    expect(JSON.parse(await readFile(join(home, ".chat-files-mcp/zotero.json"), "utf8"))).toEqual({ ZOTERO_LOCAL_API_KEY: "LOCALKEY" });
    expect((await makeLibrary(home).client.status()).state).toBe("ready");
  });

  it("never starts a multi-write transfer on a one-time grant", async () => {
    const home = await setupHome();
    const lib = makeLibrary(home);
    const file = (await lib.list()).files[0]!;
    zotero.state.remember = false;
    expect(await lib.client.authorize()).toEqual({ remembered: false });
    expect((await lib.client.status()).state).toBe("needs_key");
    expect((await makeLibrary(home).client.status()).state).toBe("needs_key");
    expect((await lib.organizeFile(file.id, "Papers")).status).toBe("failed");
    expect((await lib.organizeFile(file.id, "Papers/New")).status).toBe("failed");
    expect(zotero.state.items.size).toBe(0);
    expect(zotero.state.collections.size).toBe(1);
    zotero.state.remember = true;
    await lib.client.authorize();
    expect((await lib.organizeFile(file.id, "Papers")).status).toBe("imported");
    expect(zotero.state.items.size).toBe(1);
  });

  it("imports into a (new nested) collection, verifies, remembers, and trashes only on request", async () => {
    const home = await setupHome();
    const trash = vi.fn(async () => {});
    const lib = makeLibrary(home, trash);
    const { files } = await lib.list();
    const paper = files.find((f) => f.name === "paper.pdf")!;
    const deck = files.find((f) => f.name === "deck.pptx")!;

    expect((await lib.importFile(paper.id, "AAAAAAAA", false)).error).toMatch(/Authorize/);
    await lib.client.authorize();
    await lib.collections();
    const llm = await lib.ensureCollection("Papers/LLM");
    expect(llm.key).not.toBe("AAAAAAAA");
    expect(zotero.state.collections.get(llm.key)).toEqual({ name: "LLM", parentCollection: "AAAAAAAA" });

    const first = await lib.importFile(paper.id, llm.key, false);
    expect(first).toMatchObject({ status: "imported", collection: "Papers/LLM", trashed: false });
    const item = zotero.state.items.get(first.key!)!;
    expect(item).toMatchObject({ itemType: "attachment", linkMode: "imported_file", filename: "paper.pdf", collections: [llm.key] });
    expect(item.tags).toEqual([{ tag: "multica" }, { tag: "wecom" }]);
    expect(trash).not.toHaveBeenCalled();

    // A fresh list knows it is already there; importing again does not duplicate.
    const again = makeLibrary(home, trash);
    await again.client.authorize();
    const relisted = (await again.list()).files.find((f) => f.name === "paper.pdf")!;
    expect(relisted.imported).toMatchObject({ key: first.key, collection: "Papers/LLM" });
    expect(await again.importFile(relisted.id, llm.key, true)).toMatchObject({ status: "already_imported", trashed: true });
    expect(zotero.state.items.size).toBe(1);
    expect(trash).toHaveBeenCalledWith(paper.path);

    const second = await lib.importFile(deck.id, "AAAAAAAA", true);
    expect(second).toMatchObject({ status: "imported", trashed: true });
    expect(await lib.importFile(deck.id, "AAAAAAAA", false)).toMatchObject({ status: "failed", error: expect.stringMatching(/no longer listed/) });
  });

  it("organizes only selected files in My Library and deduplicates simultaneous and later retries", async () => {
    const home = await setupHome();
    const untouched = join(home, "Downloads/untouched.pdf");
    await put(untouched, "other document");
    const trash = vi.fn(async () => {});
    const lib = makeLibrary(home, trash);
    await lib.client.authorize();
    const { files } = await lib.list();
    const paper = files.find((f) => f.name === "paper.pdf")!;
    const deck = files.find((f) => f.name === "deck.pptx")!;
    const { items, collections, uploads, requests } = zotero.state;
    const original = { filename: "unrelated.pdf", collections: ["AAAAAAAA"] };
    items.set("OTHER001", structuredClone(original));

    const [one, two, retry] = await Promise.all([
      lib.organizeFile(paper.id, "papers"),
      lib.organizeFile(deck.id, "PAPERS / Slides"),
      lib.organizeFile(deck.id, "Unnecessary"),
    ]);
    expect(one).toMatchObject({ status: "imported", collection: "Papers" });
    expect(two).toMatchObject({ status: "imported", collection: "Papers/Slides" });
    expect(retry).toMatchObject({ status: "already_imported", key: two.key });
    expect(items.get(one.key!)).toMatchObject({ filename: paper.name, collections: ["AAAAAAAA"] });
    const [slides, child] = [...collections.entries()][1]!;
    expect(child).toEqual({ name: "Slides", parentCollection: "AAAAAAAA" });
    expect(items.get(two.key!)).toMatchObject({ filename: deck.name, collections: [slides] });

    const again = makeLibrary(home, trash);
    await again.list();
    expect(await again.organizeFile(paper.id, "Other")).toMatchObject({ status: "already_imported", key: one.key });
    expect(uploads.size).toBe(2);
    expect(collections.size).toBe(2);
    expect(items.size).toBe(3);
    expect(items.get("OTHER001")).toEqual(original);
    expect((await again.list()).files.find((f) => f.path === untouched)?.imported).toBeNull();
    expect(await readFile(untouched, "utf8")).toBe("other document");
    expect(trash).not.toHaveBeenCalled();
    expect(requests.filter((p) => !/^\/api\/(?:$|local\/|users\/0\/)/.test(p))).toEqual([]);
  });

  it("trashes only newly verified agent imports and leaves duplicates in place", async () => {
    const home = await setupHome();
    const trash = vi.fn(async () => {});
    const lib = makeLibrary(home, trash);
    await lib.client.authorize();
    const { files } = await lib.list();
    const [first, second] = files;
    const copy = join(home, "Downloads/copy.pdf");
    await writeFile(copy, await readFile(first!.path));
    const duplicate = (await lib.list()).files.find(f => f.path === copy)!;
    const result = await lib.organizeFile(first!.id, "Papers", true);
    expect(result).toMatchObject({ status: "imported", trashed: true, error: "" });
    expect(await lib.organizeFile(duplicate.id, "Other", true)).toMatchObject({
      status: "already_imported", key: result.key, trashed: false,
    });
    expect(await lib.organizeFile(second!.id, "Papers", false)).toMatchObject({ status: "imported", trashed: false });
    expect(trash).toHaveBeenCalledTimes(1);
    expect(trash).toHaveBeenCalledWith(first!.path);
  });

  it("keeps the original when an agent transfer fails or Zotero returns the wrong checksum", async () => {
    const trash = vi.fn(async () => {});
    const lib = makeLibrary(await setupHome(), trash);
    await lib.client.authorize();
    const file = (await lib.list()).files[0]!;
    zotero.state.failUploads = true;
    expect(await lib.organizeFile(file.id, "Papers", true)).toMatchObject({ status: "failed", trashed: false });
    zotero.state.failUploads = false;
    vi.spyOn(lib.client, "attachmentMd5").mockResolvedValueOnce("mismatch");
    expect(await lib.organizeFile(file.id, "Papers", true)).toMatchObject({
      status: "failed", trashed: false, error: expect.stringMatching(/does not match/),
    });
    expect(trash).not.toHaveBeenCalled();
  });

  it("preserves edits made during upload and reports cleanup errors separately", async () => {
    const trash = vi.fn(async () => { throw new Error("Trash unavailable"); });
    const lib = makeLibrary(await setupHome(), trash);
    await lib.client.authorize();
    const { files } = await lib.list();
    const first = files[0]!;
    const getHash = lib.client.attachmentMd5.bind(lib.client);
    vi.spyOn(lib.client, "attachmentMd5").mockImplementationOnce(async (key) => {
      const hash = await getHash(key);
      await writeFile(first.path, "edited during upload");
      return hash;
    });
    expect(await lib.organizeFile(first.id, "Papers", true)).toMatchObject({
      status: "imported", trashed: false, error: expect.stringMatching(/changed/),
    });
    expect(trash).not.toHaveBeenCalled();
    expect(await readFile(first.path, "utf8")).toBe("edited during upload");
    expect(await lib.organizeFile(files[1]!.id, "Papers", true)).toMatchObject({
      status: "imported", trashed: false, error: "Trash unavailable",
    });
    expect(zotero.state.items.size).toBe(2);
  });

  it("rejects unsafe, ambiguous and stale suggestions before creating collections or items", async () => {
    const home = await setupHome();
    const lib = makeLibrary(home);
    await lib.client.authorize();
    const file = (await lib.list()).files[0]!;
    expect(() => lib.organizeFile(file.id, "../Other")).toThrow("Invalid");
    expect(await lib.organizeFile("missing", "New")).toMatchObject({ status: "failed" });
    zotero.state.collections.set("BBBBBBBB", { name: "PAPERS", parentCollection: false });
    expect(await lib.organizeFile(file.id, "papers/Other")).toMatchObject({ error: expect.stringMatching(/Ambiguous/) });
    await writeFile(file.path, "different contents");
    expect(await lib.organizeFile(file.id, "Other")).toMatchObject({ error: expect.stringMatching(/changed/) });
    expect(zotero.state.collections.size).toBe(2);
    expect(zotero.state.items.size).toBe(0);
  });

  it("sends large files as multipart, refuses oversized ones, and removes the item when an upload fails", async () => {
    const home = await setupHome();
    // Bytes that a text decoder would mangle, plus CRLFs, to prove the body arrives byte-exact.
    await writeFile(join(home, "Downloads/big.pdf"), Buffer.from([0, 255, 13, 10, 13, 10, 128, 45, 45, 10, 10, 200]));
    const lib = makeLibrary(home, undefined, { multipartFrom: 8, max: 1000 });
    await lib.client.authorize();
    const files = (await lib.list()).files;
    const big = files.find((f) => f.name === "big.pdf")!;
    const small = files.find((f) => f.name === "deck.pptx")!;
    expect(await lib.importFile(big.id, "AAAAAAAA", false)).toMatchObject({ status: "imported" });
    const sent = [...zotero.state.uploads.values()].at(-1)!;
    expect(sent.multipart).toBe(true);
    expect(sent.data).toEqual(Buffer.from([0, 255, 13, 10, 13, 10, 128, 45, 45, 10, 10, 200]));

    const tiny = makeLibrary(home, undefined, { multipartFrom: 8, max: 5 });
    await tiny.client.authorize();
    await tiny.list();
    expect(await tiny.importFile(small.id, "AAAAAAAA", false)).toMatchObject({ status: "failed", error: expect.stringMatching(/Too large/) });
    expect(zotero.state.items.size).toBe(1);

    zotero.state.failUploads = true;
    expect(await lib.importFile(small.id, "AAAAAAAA", false)).toMatchObject({ status: "failed", error: expect.stringMatching(/HTTP 500/) });
    expect(zotero.state.items.size).toBe(1); // the empty attachment was erased again
  });

  it("renames in place, keeps the import record, and refuses unsafe or clashing names", async () => {
    const home = await setupHome();
    await put(join(home, "Downloads/other.pdf"), "other");
    const lib = makeLibrary(home);
    await lib.client.authorize();
    const files = (await lib.list()).files;
    const deck = files.find((f) => f.name === "deck.pptx")!;
    expect((await lib.importFile(deck.id, "AAAAAAAA", false)).status).toBe("imported");

    for (const bad of ["", "  ", "..", "a/b.pptx", "a\\b.pptx", "x:y.pptx", "nul\u0000.pptx"]) {
      await expect(lib.renameFile(deck.id, bad)).rejects.toThrow(/not a valid file name/);
    }
    await expect(lib.renameFile(deck.id, "other.pdf")).rejects.toThrow(/already exists/);
    expect(await lib.renameFile(deck.id, "deck.pptx")).toMatchObject({ id: deck.id });

    const renamed = await lib.renameFile(deck.id, " Talk 2026.pptx ");
    expect(renamed).toMatchObject({ name: "Talk 2026.pptx", ext: "pptx", path: join(home, "Downloads/Talk 2026.pptx") });
    expect(renamed.id).not.toBe(deck.id);
    expect(await readFile(renamed.path, "utf8")).toBe("pptx bytes");
    await expect(readFile(deck.path)).rejects.toThrow();
    await expect(lib.renameFile(deck.id, "again.pptx")).rejects.toThrow(/no longer listed/);
    // The "already in Zotero" mark follows the file to its new name.
    const relisted = (await makeLibrary(home).list()).files.find((f) => f.name === "Talk 2026.pptx")!;
    expect(relisted.imported).not.toBeNull();
    // A case-only rename works on case-insensitive disks too.
    expect((await lib.renameFile(renamed.id, "talk 2026.pptx")).name).toBe("talk 2026.pptx");
  });

  it("moves a listed file to Trash and forgets it", async () => {
    const home = await setupHome();
    const trash = vi.fn(async () => {});
    const lib = makeLibrary(home, trash);
    const deck = (await lib.list()).files.find((f) => f.name === "deck.pptx")!;
    expect(await lib.trashFile(deck.id)).toEqual({ id: deck.id, trashed: true });
    expect(trash).toHaveBeenCalledWith(deck.path);
    await expect(lib.trashFile(deck.id)).rejects.toThrow(/no longer listed/);
    await expect(lib.trashFile("never-listed")).rejects.toThrow(/no longer listed/);
  });

  it("rejects ids it never listed and malformed collection keys", async () => {
    const home = await setupHome();
    const lib = makeLibrary(home);
    expect((await lib.importFile("nope", "AAAAAAAA", false)).error).toMatch(/no longer listed/);
    const { files } = await lib.list();
    expect((await lib.importFile(files[0]!.id, "../x", false)).error).toMatch(/collection/);
    expect(() => lib.pathOf("nope")).toThrow(/no longer listed/);
  });
});
