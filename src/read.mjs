/** **A site as the index holds it**, read from what the site publishes. An mndsite site says who it is
 *  (`mnd.json`), its pages (`site-meta.json`), their words (`search-index.json`) and its system cards. Any other site is
 *  read from its sitemap, or from the links on its first page. What a site says is text of a known
 *  length or it is left out: nothing here is trusted. */
import { readFile, realpath } from "node:fs/promises";
import { join, sep } from "node:path";
import { is_web } from "./config.mjs";
import { plain, read_html } from "./html.mjs";
import { get } from "./net.mjs";
import { system_of } from "./system.mjs";

const PAGES = 5000;
const CRAWL = 200;
const TEXT = 60_000;
const MB = 1048576;

const str = (v, max = 300) => typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "";
const list = (v) => Array.isArray(v) ? v : [];
const words_of = (x) => typeof x === "string" ? x : x && typeof x === "object" ? (typeof x.text === "string" ? x.text : Object.values(x).map(words_of).join(" ")) : "";
const day = (v) => /^\d{4}-\d{2}-\d{2}/.test(v ?? "") ? v.slice(0, 10) : "";


// ── Where a site's files come from ──

/** The files of a site on the web. */
export const web_source = (base, inside = false, fetcher = get) => ({
  base, get: (path, limit) => fetcher(new URL(path, base).href, { inside, limit }),
});

/** The files of a site built in a folder here, by the same addresses. */
export const folder_source = (base, dir) => ({
  base,
  async get(path) {
    const inside = decodeURIComponent(new URL(path, base).pathname.slice(new URL(base).pathname.length));
    const root = await realpath(dir);
    for (const file of inside === "" || inside.endsWith("/") ? [join(root, inside, "index.html")] : [join(root, inside), join(root, inside, "index.html"), join(root, `${inside}.html`)]) {
      const real = await realpath(file).catch(() => null);
      if (!real?.startsWith(root + sep)) continue;
      const text = await readFile(real, "utf8").catch(() => null);
      if (text !== null) return { text, url: new URL(path, base).href, type: real.endsWith(".html") ? "text/html" : "" };
    }
    return null;
  },
});

/** A JSON file of the site's; null when it has none, or answers with a page in its place. */
async function json(source, path) {
  const got = await source.get(path, 12 * MB);
  if (!got) return null;
  try { return JSON.parse(got.text); }
  catch { if (/^\s*</.test(got.text)) return null; throw new Error(`${path} does not read as JSON`); }
}

/** An address the site gives, made whole; undefined when it is not on the web or, for `own`, not the site's.
 *  mndsite's addresses are `rooted`: `/guide` is the site's own `guide`, wherever the site is served. */
function whole(base, url, { own = true, rooted = true, from = base } = {}) {
  if (typeof url !== "string" || !url || url.length > 2000) return undefined;
  try {
    const at = new URL(rooted && /^\/(?!\/)/.test(url) ? url.slice(1) || "." : url, from);
    if (!["http:", "https:"].includes(at.protocol) || at.username || at.password) return undefined;
    return own && !at.href.startsWith(base) ? undefined : at.href;
  } catch { return undefined; }
}
const page_address = (base, url) => {
  const at = whole(base, url);
  return at && !/[?#]/.test(at) && !/\.\w+$/.test(at) ? at.replace(/\/*$/, "/") : at;
};


// ── Reading ──

/** The networks a site says it belongs to: in its `mnd.json`, or a `<link rel="mnd-network">` on its first page. */
export async function networks_of(source) {
  const said = await json(source, "mnd.json").catch(() => null);
  const named = [said?.network].flat().filter((x) => typeof x === "string");
  if (!named.length) {
    const home = await source.get("", 2 * MB);
    const link = home && read_html(home.text).network;
    if (link) named.push(link);
  }
  return named.filter(is_web).map((x) => new URL(x).href.replace(/\/*$/, "/"));
}

export async function read_site(source) {
  const { base } = source;
  const [said, meta] = [await json(source, "mnd.json"), await json(source, "site-meta.json")];
  const read = Array.isArray(meta?.pages) ? await read_mndsite(source, meta) : await read_any(source);
  const own = said && typeof said === "object" ? said : {};
  let { title, description, icon } = { title: str(own.title, 120), description: str(own.description), icon: whole(base, own.icon) };
  if (!title && Array.isArray(meta?.pages)) {
    const feed = await json(source, "feed.json").catch(() => null);
    title = str(feed?.title, 120);
    description ||= str(feed?.description);
    const home = await source.get("", 2 * MB).catch(() => null);
    const page = home && read_html(home.text);
    // An mndsite page is titled "Page – Site"
    title ||= str(page?.title.split(" – ").at(-1), 120);
    description ||= str(page?.description);
    icon ||= page?.icon && whole(base, page.icon, { rooted: false });
  }
  const repo = whole(base, own.repo, { own: false });
  // The site's system cards, where it has them; a card's page is told from the file's own address
  const cards = whole(base, own.system);
  const system = cards ? system_of(await json(source, cards), (page) => whole(base, page, { rooted: false, from: cards })) : null;
  return {
    title: title || read.title, description: description || read.description || "", icon: icon || read.icon || "",
    repo: repo ?? "", app: whole(base, own.app) ?? "", system, pages: read.pages, known: read.known ?? {},
    charts: list(own.charts).slice(0, 200).flatMap((c) => {
      const url = whole(base, c?.url);
      return url ? [{ url, page: page_address(base, c.page) ?? base, title: str(c.title, 160) || "Untitled", text: str(c.text) }] : [];
    }),
  };
}

async function read_mndsite(source, meta) {
  const { base } = source;
  const search = await json(source, "search-index.json") ?? {};
  // How long each page is, and its sections, where the site tells of them (`pages.json`)
  const outlined = await json(source, "pages.json").catch(() => null);
  const from = new URL("pages.json", base).href;
  const known = {};
  for (const c of list(outlined?.cards).slice(0, 2 * PAGES)) {
    const url = page_address(base, typeof c?.page === "string" ? whole(base, c.page, { rooted: false, from }) : null);
    if (url && c.size > 0 && c.size < 1e6) known[url] = { size: Math.round(c.size), sections: list(c.sections).slice(0, 12).map((s) => ({ title: str(s?.title, 80), body: str(s?.body, 130) })).filter((s) => s.title) };
  }
  const seen = new Set();
  const pages = meta.pages.slice(0, PAGES).flatMap((p) => {
    const url = page_address(base, p?.url);
    if (!url || seen.has(url)) return [];
    seen.add(url);
    const text = str(words_of(search[p.url]), TEXT);
    const tags = Object.values(p.facets ?? {}).flat().map((t) => str(t, 60)).filter(Boolean).slice(0, 20);
    return [{ url, title: str(p.name, 200) || "Untitled", summary: str(p.desc) || str(p.excerpt), text, date: day(p.published), tags,
              shows: [...new Set(list(p.shows).filter((k) => typeof k === "string" && /^[a-z-]{1,20}$/.test(k)))].slice(0, 12),
              links: links_of(base, p.links) }];
  });
  return { title: "", pages, known };
}

const links_of = (base, links, how = {}) => [...new Set(list(links).flatMap((l) => {
  const at = whole(base, l, { own: false, ...how });
  return at ? [at.replace(/#.*$/, "")] : [];
}))].filter((l) => l !== base).slice(0, 100);

/** A site made with anything else: its sitemap's pages, or its first page's and theirs. */
async function read_any(source) {
  const { base } = source;
  const home = await source.get("", 2 * MB);
  if (!home) throw new Error("There is no page at this address");
  const map = await source.get("sitemap.xml", 5 * MB).catch(() => null);
  const own = (url) => whole(base, url, { rooted: false })?.replace(/[?#].*$/, "");
  const file = /\.(?!html?$)[a-z0-9]{2,5}$/i;
  const wanted = (urls) => urls.map(own).filter((u) => u && !file.test(new URL(u).pathname));
  const listed = map ? wanted([...map.text.matchAll(/<loc>([^<]{1,2000})<\/loc>/g)].map((m) => plain(m[1]))) : [];

  const first = read_html(home.text);
  const queue = [...new Set([base, ...(listed.length ? listed : wanted(first.links))])];
  const pages = [];
  const seen = new Set(queue);
  for (let at = 0; at < queue.length && at < CRAWL; at += 6) {
    const batch = await Promise.all(queue.slice(at, Math.min(at + 6, CRAWL)).map(async (url) => {
      const got = url === base ? home : await source.get(url, 2 * MB).catch(() => null);
      return got && (url === base || /html/.test(got.type)) ? { url, ...read_html(got.text) } : null;
    }));
    for (const p of batch) {
      if (!p) continue;
      if (!listed.length) for (const next of wanted(p.links)) if (!seen.has(next) && queue.length < CRAWL) { seen.add(next); queue.push(next); }
      if (p.hidden) continue;
      pages.push({ url: p.url, title: str(p.heading, 200) || str(p.title, 200) || "Untitled", summary: str(p.description) || str(p.text, 200), text: str(p.text, TEXT), date: "", tags: [],
                   links: links_of(base, p.links, { rooted: false, from: p.url }) });
    }
  }
  return { title: str(first.title, 120) || new URL(base).host, description: str(first.description), icon: first.icon && whole(base, first.icon, { rooted: false }), pages };
}
