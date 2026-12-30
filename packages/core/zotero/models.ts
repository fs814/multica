import { decodeHTML } from "entities/decode";
import { z } from "zod";
import { parseWithFallback } from "../api/schema";

/**
 * Zotero space: documents kept by WeCom / WeChat chat history and the
 * Downloads folder, transferred into the local Zotero desktop library.
 * Desktop main does the file and Zotero work; this is the renderer contract.
 */

export const ZOTERO_SOURCES = ["wecom", "wechat", "downloads"] as const;
export type ZoteroSource = (typeof ZOTERO_SOURCES)[number];

export const ZOTERO_KINDS = ["pdf", "word", "slides", "sheet", "other"] as const;
export type ZoteroFileKind = (typeof ZOTERO_KINDS)[number];

export const zoteroRootSchema = z.object({
  source: z.enum(ZOTERO_SOURCES),
  account: z.string().default(""),
  path: z.string(),
});

export const zoteroFileSchema = z.object({
  id: z.string(),
  name: z.string(),
  ext: z.string(),
  size: z.number(),
  modifiedAt: z.string(),
  month: z.string(),
  source: z.enum(ZOTERO_SOURCES),
  account: z.string().default(""),
  path: z.string(),
  imported: z
    .object({ key: z.string(), collection: z.string().default(""), at: z.string() })
    .nullable()
    .default(null),
});

export const zoteroCatalogSchema = z.object({
  roots: z.array(zoteroRootSchema).default([]),
  files: z.array(zoteroFileSchema).default([]),
  errors: z.array(z.string()).default([]),
});

export const zoteroStatusSchema = z.object({
  state: z.enum(["ready", "needs_key", "disabled", "not_running"]).catch("not_running"),
  url: z.string(),
  message: z.string().default(""),
});

const feedCatalogSchema = z.object({
  feeds: z.array(z.object({ id: z.number(), name: z.string() })),
  articles: z.array(z.object({
    id: z.string(), feedId: z.number(), title: z.string(), authors: z.string(),
    date: z.string(), unread: z.boolean(),
    url: z.string().transform(value => {
      if (!URL.canParse(value)) return "";
      const url = new URL(value);
      return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? url.href : "";
    }),
  })),
});
export type ZoteroFeedCatalog = z.infer<typeof feedCatalogSchema>;
export type ZoteroFeedArticle = ZoteroFeedCatalog["articles"][number];

export function parseFeedCatalog(value: unknown) {
  return parse<ZoteroFeedCatalog>(value, feedCatalogSchema, "local-zotero:feeds");
}

// Feed HTML is untrusted. Return plain text for React, never HTML or embedded media.
export function feedText(value: unknown) {
  const text = z.string().parse(value);
  return decodeHTML(text.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<(?:br|\/(?:p|li|div|h[1-6]|blockquote|tr))\b[^>]*>/gi, "\n")
    .replace(/<\/?[a-z][^<>]*>/gi, "")).replace(/\r/g, "").replace(/\n[ \t]*\n+/g, "\n\n").trim();
}

const zoteroAttachmentSchema = z.object({
  key: z.string().regex(/^[A-Z0-9]{8}$/),
  filename: z.string(),
  title: z.string(),
  authors: z.string(),
  collections: z.array(z.string()),
  pdf: z.boolean(),
});
export type ZoteroAttachment = z.infer<typeof zoteroAttachmentSchema>;

export const zoteroCollectionSchema = z.object({ key: z.string(), path: z.string() });

export const zoteroImportResultSchema = z.object({
  id: z.string(),
  status: z.enum(["imported", "already_imported", "failed"]).catch("failed"),
  key: z.string().nullable().default(null),
  collection: z.string().default(""),
  trashed: z.boolean().default(false),
  error: z.string().default(""),
});

export type ZoteroRoot = z.infer<typeof zoteroRootSchema>;
export type ZoteroFile = z.infer<typeof zoteroFileSchema>;
export type ZoteroCatalog = z.infer<typeof zoteroCatalogSchema>;
export type ZoteroStatus = z.infer<typeof zoteroStatusSchema>;
export type ZoteroCollection = z.infer<typeof zoteroCollectionSchema>;
export type ZoteroImportResult = z.infer<typeof zoteroImportResultSchema>;

/** Window bridge exposed by Desktop preload as `desktopAPI.zotero`. */
export interface LocalZoteroBridge {
  /** Scan WeCom, WeChat and Downloads for documents. */
  list(): Promise<unknown>;
  /** Read-only access to My Library. Only an attachment key goes back to main. */
  attachments(): Promise<unknown>;
  feeds(): Promise<unknown>;
  article(id: string): Promise<unknown>;
  openPdf(key: string): Promise<unknown>;
  status(): Promise<unknown>;
  /** Ask Zotero for a local API write key; resolves when the user answers Zotero's dialog. */
  authorize(): Promise<unknown>;
  collections(): Promise<unknown>;
  /** Key of collection "A/B", created when missing. */
  ensureCollection(path: string): Promise<unknown>;
  /** Import one listed file (by id from the last list()) into a collection. */
  importFile(id: string, collectionKey: string, trashOriginal: boolean): Promise<unknown>;
  /** Only newly uploaded and verified files are eligible for agent cleanup. */
  organizeFile(id: string, collectionPath: string, trashOriginal: boolean): Promise<unknown>;
  /** Show the file in Finder / Explorer. */
  reveal(id: string): Promise<unknown>;
  /** Preview the file: Quick Look on macOS, the default app elsewhere. */
  preview(id: string): Promise<unknown>;
  /** Move the file to the system Trash / Recycle Bin. */
  trash(id: string): Promise<unknown>;
  /** Rename the file in its folder; resolves to the updated file entry. */
  rename(id: string, name: string): Promise<unknown>;
}

function parse<T>(value: unknown, schema: z.ZodType, endpoint: string): T {
  const parsed = parseWithFallback<T | null>(value, schema, null, { endpoint });
  if (!parsed) throw new Error(`Invalid Zotero response (${endpoint})`);
  return parsed;
}

export const parseZoteroAttachments = (v: unknown) =>
  parse<ZoteroAttachment[]>(v, z.array(zoteroAttachmentSchema), "local-zotero:attachments");

export function filterZoteroAttachments(files: readonly ZoteroAttachment[], query: string, pdfOnly: boolean) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return files.filter(file => {
    if (pdfOnly && !file.pdf) return false;
    if (!words.length) return true;
    const text = [file.filename, file.title, file.authors, ...file.collections].join(" ").toLowerCase();
    return words.every(word => text.includes(word));
  });
}

export const parseZoteroCatalog = (v: unknown) => parse<ZoteroCatalog>(v, zoteroCatalogSchema, "local-zotero:list");
export const parseZoteroStatus = (v: unknown) => parse<ZoteroStatus>(v, zoteroStatusSchema, "local-zotero:status");
export const parseZoteroCollections = (v: unknown) =>
  parse<ZoteroCollection[]>(v, z.array(zoteroCollectionSchema), "local-zotero:collections");
export const parseZoteroCollection = (v: unknown) =>
  parse<ZoteroCollection>(v, zoteroCollectionSchema, "local-zotero:ensure-collection");
export const parseZoteroFile = (v: unknown) => parse<ZoteroFile>(v, zoteroFileSchema, "local-zotero:rename");
export const parseZoteroImportResult = (v: unknown) =>
  parse<ZoteroImportResult>(v, zoteroImportResultSchema, "local-zotero:import");

const KIND_BY_EXT: Record<string, ZoteroFileKind> = {
  pdf: "pdf",
  doc: "word", docx: "word", rtf: "word", odt: "word", pages: "word", wps: "word",
  ppt: "slides", pptx: "slides", pps: "slides", ppsx: "slides", key: "slides", odp: "slides", dps: "slides",
  xls: "sheet", xlsx: "sheet", ods: "sheet", numbers: "sheet", et: "sheet", csv: "sheet",
};

export function zoteroFileKind(ext: string): ZoteroFileKind {
  return KIND_BY_EXT[ext.toLowerCase()] ?? "other";
}

export interface ZoteroFileFilter {
  source: ZoteroSource | "all";
  kind: ZoteroFileKind | "all";
  search: string;
  hideImported: boolean;
}

export function filterZoteroFiles(files: readonly ZoteroFile[], filter: ZoteroFileFilter): ZoteroFile[] {
  const q = filter.search.trim().toLowerCase();
  return files.filter(
    (f) =>
      (filter.source === "all" || f.source === filter.source) &&
      (filter.kind === "all" || zoteroFileKind(f.ext) === filter.kind) &&
      (!filter.hideImported || !f.imported) &&
      (!q || f.name.toLowerCase().includes(q)),
  );
}

export function countZoteroSources(files: readonly ZoteroFile[]): Record<ZoteroSource | "all", number> {
  const counts = { all: files.length, wecom: 0, wechat: 0, downloads: 0 };
  for (const f of files) counts[f.source] += 1;
  return counts;
}
