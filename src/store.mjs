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
    links TEXT NOT NULL, hash TEXT NOT NULL, place INTEGER NOT NULL DEFAULT 0, shows TEXT NOT NULL DEFAULT '[]', UNIQUE(site, url));  -- its place in the site's own order, and what it holds besides words
  CREATE TABLE IF NOT EXISTS charts (
    site INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
    url TEXT NOT NULL, page TEXT NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL, UNIQUE(site, url));
  CREATE TABLE IF NOT EXISTS systems (site INTEGER PRIMARY KEY REFERENCES sites(id) ON DELETE CASCADE, cards TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS known (site INTEGER PRIMARY KEY REFERENCES sites(id) ON DELETE CASCADE, pages TEXT NOT NULL);  -- how long each page is and its sections, by its address
  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY, site INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL, count INTEGER NOT NULL, at INTEGER NOT NULL,
    pages TEXT NOT NULL DEFAULT '');  -- the pages it counts, as a list
  CREATE INDEX IF NOT EXISTS events_at ON events(at);
  CREATE INDEX IF NOT EXISTS pages_date ON pages(date);
  CREATE VIRTUAL TABLE IF NOT EXISTS words USING fts5(title, summary, tags, body, tokenize = 'porter unicode61 remove_diacritics 2', prefix = '2 3');
  CREATE TRIGGER IF NOT EXISTS pages_gone AFTER DELETE ON pages BEGIN DELETE FROM words WHERE rowid = old.id; END;`;

const DAY = 86400e3;
const row_of = (s) => s && { ...s };
const hash_of = (p) => createHash("sha256").update(JSON.stringify([p.title, p.summary, p.text, p.date, p.tags, p.links])).digest("base64url").slice(0, 22);
const words_in = (q) => String(q).slice(0, 200).match(/[\p{L}\p{M}\p{N}]+/gu)?.slice(0, 10) ?? [];

export function open_store(file) {
  if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);
  // An index made before events held their pages
  if (!db.prepare("SELECT 1 FROM pragma_table_info('events') WHERE name = 'pages'").get()) db.exec("ALTER TABLE events ADD COLUMN pages TEXT NOT NULL DEFAULT ''");
  // …or pages their places and what they show, which the next read gives
  for (const [name, type] of [["place", "INTEGER NOT NULL DEFAULT 0"], ["shows", "TEXT NOT NULL DEFAULT '[]'"]])
    if (!db.prepare("SELECT 1 FROM pragma_table_info('pages') WHERE name = ?").get(name)) db.exec(`ALTER TABLE pages ADD COLUMN ${name} ${type}`);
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
        const had = new Map(all("SELECT id, url, hash, place, shows FROM pages WHERE site = ?", site.id).map((p) => [p.url, p]));
        const fresh = !site.read;
        const [added, changed] = [[], []];
        for (const [place, p] of read.pages.entries()) {
          const hash = hash_of(p), shows = JSON.stringify(p.shows ?? []);
          const old = had.get(p.url);
          had.delete(p.url);
          if (old?.hash === hash) {
            // Neither is news of the page
            if (old.place !== place || old.shows !== shows) run("UPDATE pages SET place = ?, shows = ? WHERE id = ?", place, shows, old.id);
            continue;
          }
          (old ? changed : added).push(p);
          if (old) run("DELETE FROM pages WHERE id = ?", old.id);
          const { lastInsertRowid: id } = run("INSERT INTO pages (site, url, title, summary, date, tags, links, hash, place, shows) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            site.id, p.url, p.title, p.summary, p.date, JSON.stringify(p.tags), JSON.stringify(p.links), hash, place, shows);
          run("INSERT INTO words (rowid, title, summary, tags, body) VALUES (?, ?, ?, ?, ?)", id, p.title, p.summary, p.tags.join(" "), p.text);
        }
        for (const gone of had.values()) run("DELETE FROM pages WHERE id = ?", gone.id);
        run("DELETE FROM charts WHERE site = ?", site.id);
        for (const c of read.charts) run("INSERT OR IGNORE INTO charts VALUES (?, ?, ?, ?, ?)", site.id, c.url, c.page, c.title, c.text);
        run("DELETE FROM systems WHERE site = ?", site.id);
        if (read.system) run("INSERT INTO systems VALUES (?, ?)", site.id, JSON.stringify(read.system));
        run("DELETE FROM known WHERE site = ?", site.id);
        if (Object.keys(read.known ?? {}).length) run("INSERT INTO known VALUES (?, ?)", site.id, JSON.stringify(read.known));

        const now = Date.now();
        // A day's changes to one site are one piece of news, however often it is published
        const day = Math.floor(now / DAY) * DAY;
        const tell = (kind, pages) => {
          const today = one("SELECT id, pages FROM events WHERE site = ? AND kind = ? AND at >= ? AND pages <> '' ORDER BY id DESC", site.id, kind, day);
          const urls = [...new Set([...pages.map((p) => p.url), ...(today ? JSON.parse(today.pages) : [])])];
          if (today) run("UPDATE events SET title = ?, url = ?, count = ?, at = ?, pages = ? WHERE id = ?", pages[0].title, pages[0].url, urls.length, now, JSON.stringify(urls), today.id);
          else run("INSERT INTO events (site, kind, title, url, count, at, pages) VALUES (?, ?, ?, ?, ?, ?, ?)", site.id, kind, pages[0].title, pages[0].url, pages.length, now, JSON.stringify(urls));
        };
        // A page new today is new, not updated as well
        const news = new Set(all("SELECT pages FROM events WHERE site = ? AND kind = 'added' AND at >= ? AND pages <> ''", site.id, day).flatMap((e) => JSON.parse(e.pages)));
        if (fresh) run("INSERT INTO events (site, kind, title, url, count, at) VALUES (?, 'joined', ?, ?, ?, ?)", site.id, read.title, site.address, read.pages.length, now);
        else {
          // A dated page is news by its own date
          const undated = added.filter((p) => !p.date);
          if (undated.length) tell("added", undated);
          const old = changed.filter((p) => !news.has(p.url));
          if (old.length) tell("updated", old);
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
    /** Each site's system cards, by the site's id. */
    systems: () => new Map(all("SELECT y.* FROM systems y JOIN sites s ON s.id = y.site WHERE s.state = 'approved'").map((r) => [r.site, JSON.parse(r.cards)])),
    /** How long each of a site's pages is, and its sections, by their addresses. */
    known: (site) => JSON.parse(one("SELECT pages FROM known WHERE site = ?", site)?.pages ?? "{}"),
    /** Every page, site by site, in each site's own order. */
    pages: () => all("SELECT p.*, s.name, s.title AS site_title, s.address, s.icon FROM pages p JOIN sites s ON s.id = p.site WHERE s.state = 'approved' ORDER BY p.site, p.place, p.id"),
    /** Every page's words, by the page's id. */
    texts: () => new Map(all("SELECT rowid AS id, body FROM words").map((r) => [r.id, r.body])),
    activity: (limit, site = "") => all(`
      SELECT * FROM (
        SELECT e.kind, e.title, e.url, '' AS summary, e.count, e.at, e.pages, '[]' AS tags, s.name, s.title AS site_title, s.address, s.icon FROM events e JOIN sites s ON s.id = e.site WHERE s.state = 'approved'
        UNION ALL
        SELECT 'post', p.title, p.url, p.summary, 1, unixepoch(p.date) * 1000, '', p.tags, s.name, s.title, s.address, s.icon FROM pages p JOIN sites s ON s.id = p.site
          WHERE s.state = 'approved' AND p.date <> '' AND p.date <= date('now', '+1 day') AND unixepoch(p.date) IS NOT NULL)
      WHERE ?1 = '' OR name = ?1 ORDER BY at DESC, title LIMIT ?2`, site, limit),
    /** What the pages at `urls` are called now; one that is gone is left out. */
    named: (urls) => urls.flatMap((url) => one("SELECT url, title FROM pages WHERE url = ?", url) ?? []).map(row_of),
    /** The best pages for a reader's words: all of them first, any of them when no page has all. */
    search(q, { limit = 20, site = "" } = {}) {
      const terms = words_in(q);
      if (!terms.length) return [];
      const ask = (match) => all(`
        SELECT p.url, p.title, p.summary, p.date, p.tags, p.shows, s.name, s.title AS site_title, s.address, s.icon,
          snippet(words, 3, '', '', '…', 28) AS found
        FROM words JOIN pages p ON p.id = words.rowid JOIN sites s ON s.id = p.site
        WHERE words MATCH ?1 AND s.state = 'approved' AND (?2 = '' OR s.name = ?2)
        ORDER BY bm25(words, 10, 4, 5, 1) LIMIT ?3`, match, site, limit);
      const each = terms.map((t) => `"${t}"*`);
      const best = ask(each.join(" AND "));
      const got = best.length || terms.length === 1 ? best : ask(each.join(" OR "));
      // A page is told by its own summary, unless the words are only in its text
      const said = (r) => { const own = `${r.title} ${r.summary}`.toLowerCase(); return !!r.summary && terms.every((t) => own.includes(t.toLowerCase())); };
      return got.map((r) => ({ ...r, found: said(r) ? "" : r.found }));
    },
  };
  return store;
}
