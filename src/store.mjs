/** **The index itself**: one SQLite file, its search included, so there is no database to run. Sites
 *  can always be read again; what only lives here is who joined and what the owner decided. */
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

const SCHEMA = `
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS sites (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, address TEXT NOT NULL UNIQUE,
    source TEXT NOT NULL,             -- config, admin or joined
    state TEXT NOT NULL,              -- approved, pending or blocked
    kind TEXT NOT NULL DEFAULT 'site', live TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '',
    icon TEXT NOT NULL DEFAULT '', repo TEXT NOT NULL DEFAULT '', app TEXT NOT NULL DEFAULT '',
    joined INTEGER NOT NULL, tried INTEGER, read INTEGER, changed INTEGER, failing INTEGER, error TEXT);
  CREATE TABLE IF NOT EXISTS pages (
    id INTEGER PRIMARY KEY, site INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
    url TEXT NOT NULL, title TEXT NOT NULL, summary TEXT NOT NULL, date TEXT NOT NULL, tags TEXT NOT NULL,
    links TEXT NOT NULL, hash TEXT NOT NULL, UNIQUE(site, url));
  CREATE TABLE IF NOT EXISTS charts (
    site INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
    url TEXT NOT NULL, page TEXT NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL, UNIQUE(site, url));
  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY, site INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL, count INTEGER NOT NULL, at INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS events_at ON events(at);
  CREATE INDEX IF NOT EXISTS pages_date ON pages(date);
  CREATE VIRTUAL TABLE IF NOT EXISTS words USING fts5(title, summary, tags, body, tokenize = 'porter unicode61 remove_diacritics 2', prefix = '2 3');
  CREATE TRIGGER IF NOT EXISTS pages_gone AFTER DELETE ON pages BEGIN DELETE FROM words WHERE rowid = old.id; END;`;

const row_of = (s) => s && { ...s };
const hash_of = (p) => createHash("sha256").update(JSON.stringify([p.title, p.summary, p.text, p.date, p.tags, p.links])).digest("base64url").slice(0, 22);
const words_in = (q) => String(q).slice(0, 200).match(/[\p{L}\p{M}\p{N}]+/gu)?.slice(0, 10) ?? [];

export function open_store(file) {
  if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);
  const held = new Map();
  const sql = (text) => held.get(text) ?? held.set(text, db.prepare(text)).get(text);
  const all = (text, ...with_) => sql(text).all(...with_).map(row_of);
  const one = (text, ...with_) => row_of(sql(text).get(...with_));
  const run = (text, ...with_) => sql(text).run(...with_);
  const whole = (work) => {
    db.exec("BEGIN IMMEDIATE");
    try { const out = work(); db.exec("COMMIT"); return out; } catch (error) { db.exec("ROLLBACK"); throw error; }
  };

  const store = {
    close: () => db.close(),

    // ── Sites ──
    sites: (state) => state ? all("SELECT * FROM sites WHERE state = ? ORDER BY id", state) : all("SELECT * FROM sites ORDER BY id"),
    site: (key) => one("SELECT * FROM sites WHERE name = ? OR address = ?", key, key),
    /** A name no site has: the one asked for, or it with a number. */
    free_name(name) {
      for (let n = 1; ; n++) { const tried = n === 1 ? name : `${name}-${n}`; if (!store.site(tried)) return tried; }
    },
    add({ name, address, source, state, kind = "site", live = "" }) {
      run("INSERT INTO sites (name, address, source, state, kind, live, joined) VALUES (?, ?, ?, ?, ?, ?, ?)", name, address, source, state, kind, live, Date.now());
      return store.site(name);
    },
    set(id, values) {
      const keys = Object.keys(values);
      run(`UPDATE sites SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`, ...keys.map((k) => values[k] ?? null), id);
    },
    remove: (id) => run("DELETE FROM sites WHERE id = ?", id),

    /** A site's pages replaced by what was just read: only what changed is written, and told once. */
    save(site, read) {
      return whole(() => {
        const had = new Map(all("SELECT id, url, hash FROM pages WHERE site = ?", site.id).map((p) => [p.url, p]));
        const fresh = !site.read;
        const [added, changed] = [[], []];
        for (const p of read.pages) {
          const hash = hash_of(p);
          const old = had.get(p.url);
          had.delete(p.url);
          if (old?.hash === hash) continue;
          (old ? changed : added).push(p);
          if (old) run("DELETE FROM pages WHERE id = ?", old.id);
          const { lastInsertRowid: id } = run("INSERT INTO pages (site, url, title, summary, date, tags, links, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            site.id, p.url, p.title, p.summary, p.date, JSON.stringify(p.tags), JSON.stringify(p.links), hash);
          run("INSERT INTO words (rowid, title, summary, tags, body) VALUES (?, ?, ?, ?, ?)", id, p.title, p.summary, p.tags.join(" "), p.text);
        }
        for (const gone of had.values()) run("DELETE FROM pages WHERE id = ?", gone.id);
        run("DELETE FROM charts WHERE site = ?", site.id);
        for (const c of read.charts) run("INSERT OR IGNORE INTO charts VALUES (?, ?, ?, ?, ?)", site.id, c.url, c.page, c.title, c.text);

        const now = Date.now();
        const tell = (kind, title, url, count) => run("INSERT INTO events (site, kind, title, url, count, at) VALUES (?, ?, ?, ?, ?, ?)", site.id, kind, title, url, count, now);
        if (fresh) tell("joined", read.title, site.address, read.pages.length);
        else {
          // A dated page is news by its own date
          const undated = added.filter((p) => !p.date);
          if (undated.length) tell("added", undated[0].title, undated[0].url, undated.length);
          if (changed.length) tell("updated", changed[0].title, changed[0].url, changed.length);
        }
        const moved = fresh || added.length + changed.length + had.size > 0;
        store.set(site.id, { title: read.title, description: read.description, icon: read.icon, repo: read.repo, app: read.app,
                             tried: now, read: now, failing: null, error: null, ...(moved && { changed: now }) });
        return { added: added.length, changed: changed.length, removed: had.size };
      });
    },
    tidy: () => run("DELETE FROM events WHERE at < ?", Date.now() - 365 * 86400e3),

    // ── What readers see: approved sites only ──
    counts: () => new Map(all(`SELECT s.id, (SELECT count(*) FROM pages p WHERE p.site = s.id) AS pages, (SELECT count(*) FROM charts c WHERE c.site = s.id) AS charts FROM sites s`).map((r) => [r.id, r])),
    charts: () => all("SELECT c.*, s.name, s.title AS site_title, s.address FROM charts c JOIN sites s ON s.id = c.site WHERE s.state = 'approved' ORDER BY s.id, c.rowid"),
    pages: () => all("SELECT p.*, s.name FROM pages p JOIN sites s ON s.id = p.site WHERE s.state = 'approved' ORDER BY p.id"),
    activity: (limit, site = "") => all(`
      SELECT * FROM (
        SELECT e.kind, e.title, e.url, '' AS summary, e.count, e.at, s.name, s.title AS site_title, s.address FROM events e JOIN sites s ON s.id = e.site WHERE s.state = 'approved'
        UNION ALL
        SELECT 'post', p.title, p.url, p.summary, 1, unixepoch(p.date) * 1000, s.name, s.title, s.address FROM pages p JOIN sites s ON s.id = p.site
          WHERE s.state = 'approved' AND p.date <> '' AND p.date <= date('now', '+1 day') AND unixepoch(p.date) IS NOT NULL)
      WHERE ?1 = '' OR name = ?1 ORDER BY at DESC, title LIMIT ?2`, site, limit),
    /** The best pages for a reader's words: all of them first, any of them when no page has all. */
    search(q, { limit = 20, site = "" } = {}) {
      const terms = words_in(q);
      if (!terms.length) return [];
      const ask = (match) => all(`
        SELECT p.url, p.title, p.summary, p.date, p.tags, s.name, s.title AS site_title, s.address,
          snippet(words, 3, '', '', '…', 28) AS found
        FROM words JOIN pages p ON p.id = words.rowid JOIN sites s ON s.id = p.site
        WHERE words MATCH ?1 AND s.state = 'approved' AND (?2 = '' OR s.name = ?2)
        ORDER BY bm25(words, 10, 4, 5, 1) LIMIT ?3`, match, site, limit);
      const each = terms.map((t) => `"${t}"*`);
      const best = ask(each.join(" AND "));
      return best.length || terms.length === 1 ? best : ask(each.join(" OR "));
    },
  };
  return store;
}
