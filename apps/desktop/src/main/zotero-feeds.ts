import { constants } from "node:fs";
import { copyFile, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ZoteroFeedArticle, ZoteroFeedCatalog } from "@multica/core/zotero";

async function stamp(path: string): Promise<string | null> {
  try {
    const s = await stat(path, { bigint: true });
    return [s.ino, s.size, s.mtimeNs, s.ctimeNs].join(":");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

// Zotero locks the live database. SQLite must see the WAL alongside a stable copy,
// without ever opening the live files as a SQLite connection or copying the lock file.
async function snapshot<T>(file: string, read: (db: DatabaseSync) => T): Promise<T> {
  const version = () => Promise.all([stamp(file), stamp(file + "-wal"), stamp(file + "-journal")]);
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = await version();
    if (!before[0]) throw new Error("Cannot find zotero.sqlite. Check your Zotero data directory or ZOTERO_DATA_DIR.");
    const dir = await mkdtemp(join(tmpdir(), "multica-feeds-"));
    const copy = join(dir, "zotero.sqlite");
    try {
      await copyFile(file, copy, constants.COPYFILE_FICLONE);
      if (before[1]) await copyFile(file + "-wal", copy + "-wal", constants.COPYFILE_FICLONE);
      const after = await version();
      if (before.some((v, i) => v !== after[i])) continue;
      const db = new DatabaseSync(copy, { readOnly: true });
      try {
        db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF");
        return read(db);
      } finally {
        db.close();
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  throw new Error("Zotero is updating the library. Refresh Feeds in a moment.");
}

const field = (name: "title" | "abstractNote" | "url" | "date") =>
  `coalesce((SELECT v.value FROM itemData d JOIN itemDataValues v USING(valueID)
     WHERE d.itemID=i.itemID AND d.fieldID=(SELECT fieldID FROM fields WHERE fieldName='${name}')), '')`;

export class ZoteroFeeds {
  private bodies = new Map<string, string>();

  constructor(private readonly directory: string) {}

  async list(): Promise<ZoteroFeedCatalog> {
    return snapshot(join(this.directory, "zotero.sqlite"), db => {
      const feeds = db.prepare("SELECT libraryID AS id, name FROM feeds ORDER BY name COLLATE NOCASE")
        .all().map(row => ({ id: Number(row.id), name: String(row.name) }));
      const bodies = new Map<string, string>();
      const articles: ZoteroFeedArticle[] = [];
      const rows = db.prepare(`
        SELECT i.libraryID, i.key, i.dateAdded, f.readTime,
          ${field("title")} AS title, ${field("url")} AS url, ${field("date")} AS published,
          ${field("abstractNote")} AS body,
          (SELECT group_concat(trim(coalesce(c.firstName, '') || ' ' || c.lastName), ', ' ORDER BY ic.orderIndex)
           FROM itemCreators ic JOIN creators c USING(creatorID) WHERE ic.itemID=i.itemID) AS authors
        FROM feedItems f JOIN items i USING(itemID) JOIN feeds USING(libraryID)
        WHERE NOT EXISTS (SELECT 1 FROM deletedItems WHERE itemID=i.itemID)
        ORDER BY i.dateAdded DESC, i.itemID DESC`);
      for (const row of rows.iterate()) {
        const id = String(row.libraryID) + ":" + String(row.key);
        const date = String(row.published).slice(0, 10);
        bodies.set(id, String(row.body));
        articles.push({
          id, feedId: Number(row.libraryID), title: String(row.title), url: String(row.url),
          date: /^\d{4}-\d{2}-\d{2}$/.test(date) && !date.startsWith("0000") ? date : String(row.dateAdded).slice(0, 10),
          authors: String(row.authors ?? ""), unread: row.readTime == null,
        });
      }
      articles.sort((a, b) => b.date.localeCompare(a.date));
      this.bodies = bodies;
      return { feeds, articles };
    });
  }

  article(id: string) {
    const body = this.bodies.get(id);
    if (body === undefined) throw new Error("Unknown Zotero feed article. Refresh Feeds.");
    return body;
  }
}
