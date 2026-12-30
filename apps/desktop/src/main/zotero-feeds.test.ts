// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { ZoteroFeeds } from "./zotero-feeds";

it("reads the committed WAL of a locked library, keeping deleted items out of the reader", async () => {
  const dir = await mkdtemp(join(tmpdir(), "zotero-fixture-"));
  const db = new DatabaseSync(join(dir, "zotero.sqlite"));
  try {
    db.exec(`
      PRAGMA locking_mode=EXCLUSIVE;
      PRAGMA journal_mode=WAL;
      PRAGMA wal_autocheckpoint=0;
      CREATE TABLE feeds (libraryID INTEGER, name TEXT);
      CREATE TABLE items (itemID INTEGER, libraryID INTEGER, key TEXT, dateAdded TEXT);
      CREATE TABLE feedItems (itemID INTEGER, readTime TEXT);
      CREATE TABLE deletedItems (itemID INTEGER);
      CREATE TABLE fields (fieldID INTEGER, fieldName TEXT);
      CREATE TABLE itemData (itemID INTEGER, fieldID INTEGER, valueID INTEGER);
      CREATE TABLE itemDataValues (valueID INTEGER, value TEXT);
      CREATE TABLE creators (creatorID INTEGER, firstName TEXT, lastName TEXT);
      CREATE TABLE itemCreators (itemID INTEGER, creatorID INTEGER, orderIndex INTEGER);
      INSERT INTO feeds VALUES (2,'Example'),(3,'Other');
      INSERT INTO items VALUES (1,2,'ABC','2026-01-01'),(2,3,'ABC','2026-01-02'),(3,2,'DEL','2026-01-03');
      INSERT INTO feedItems VALUES (1,NULL),(2,'2026-01-02'),(3,NULL);
      INSERT INTO deletedItems VALUES (3);
      INSERT INTO fields VALUES (1,'title'),(2,'abstractNote'),(3,'date');
      INSERT INTO itemData VALUES (1,1,1),(1,2,2),(1,3,3);
      INSERT INTO itemDataValues VALUES (1,'First'),(2,'Full article'),(3,'2026-01-10 January');
      INSERT INTO creators VALUES (1,'Ada','Lee');
      INSERT INTO itemCreators VALUES (1,1,0);
    `);
    const reader = new ZoteroFeeds(dir);
    expect(() => reader.article("2:ABC")).toThrow("Unknown");
    const result = await reader.list();
    expect(result.feeds).toHaveLength(2);
    expect(result.articles).toEqual([
      expect.objectContaining({ id: "2:ABC", date: "2026-01-10", title: "First", unread: true, authors: "Ada Lee" }),
      expect.objectContaining({ id: "3:ABC", unread: false }),
    ]);
    expect(reader.article("2:ABC")).toBe("Full article");
    expect(reader.article("3:ABC")).toBe("");
    expect(() => reader.article("2:DEL")).toThrow("Unknown");
    db.exec("INSERT INTO deletedItems VALUES (1)");
    expect((await reader.list()).articles).toHaveLength(1);
    expect(() => reader.article("2:ABC")).toThrow("Unknown");
    expect(db.prepare("SELECT count(*) AS n FROM feedItems").get()?.n).toBe(3);
  } finally {
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
