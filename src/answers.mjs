/** **What readers ask of the index** (docs/api.md), each answer by its address. A server gives them as they are asked; an index on a
 *  file host has them written once as files (`publish.mjs`). */
import { Refused } from "./indexer.mjs";
import { model_of } from "./model.mjs";
import { network_system, part_of, site_pages } from "./system.mjs";

/** The most tags told of, and pages named for each on one site. */
const TAGS = 1000;
const NAMED = 6;
/** Pages a piece of news names. */
const TOLD = 12;

/** `answers`, and `explorer`, the address of what draws the network. `config()` is the config as it is now; `files` when they are to be files, which cannot be asked for one site's part. */
export function answers_of(store, config, { files = false } = {}) {
  const open = () => config().access === "public";
  const shown = () => {
    const [counts, systems] = [store.counts(), store.systems()];
    return store.sites("approved").map((s) => ({ name: s.name, title: s.title || s.name, description: s.description, url: s.address, kind: s.kind,
      ...(s.icon && { icon: s.icon }), ...(s.repo && { repo: s.repo }), ...(s.app && { app: s.app }),
      pages: counts.get(s.id).pages, charts: counts.get(s.id).charts, cards: systems.get(s.id)?.cards.filter((c) => !c.outside).length ?? 0, joined: new Date(s.joined).toISOString(), ...(s.changed && { updated: new Date(s.changed).toISOString() }) }));
  };
  const site_of = (r) => ({ name: r.name, title: r.site_title || r.name, url: r.address });
  const number = (q, most, usual) => Math.max(1, Math.min(most, Math.trunc(Number(q.get("limit"))) || usual));
  const results = (rows) => ({ version: 1, results: rows.map((r) => ({
    url: r.url, title: r.title, site: { ...site_of(r), ...(r.icon && { icon: r.icon }) }, summary: r.found?.trim() || r.summary, ...(r.date && { date: r.date }), ...(r.tags !== "[]" && { tags: JSON.parse(r.tags) }), ...(r.shows !== "[]" && { shows: JSON.parse(r.shows) }) })) });
  const search = (q) => results(store.search(q.get("q") ?? "", { limit: number(q, 50, 20), site: q.get("site") ?? "" }));
  const activity = (q) => store.activity(number(q, 100, 30), q.get("site") ?? "").map((e) => ({ kind: e.kind, title: e.title, url: e.url, ...(e.summary && { summary: e.summary }), count: e.count, ...(e.tags !== "[]" && { tags: JSON.parse(e.tags) }), ...(e.pages && { pages: store.named(JSON.parse(e.pages).slice(0, TOLD)) }), at: new Date(e.at).toISOString(), site: { ...site_of(e), ...(e.icon && { icon: e.icon }) } }));
  const pages_read = () => store.pages().map((p) => ({ ...p, links: JSON.parse(p.links), tags: JSON.parse(p.tags) }));
  /** Each tag with the sites that use it, the first of their pages by name; those most used first. */
  const tags = () => {
    const sites = new Map(store.sites("approved").map((s) => [s.id, { title: s.title || s.name, url: s.address }]));
    const all = new Map();
    for (const p of pages_read()) for (const name of new Set(p.tags.map((t) => t.toLowerCase()))) {
      const by = all.get(name) ?? all.set(name, new Map()).get(name);
      const had = by.get(p.site) ?? by.set(p.site, { ...sites.get(p.site), count: 0, pages: [] }).get(p.site);
      had.count += 1;
      if (had.pages.length < NAMED && !had.pages.includes(p.title)) had.pages.push(p.title);
    }
    const count = (t) => t.sites.reduce((n, s) => n + s.count, 0);
    return [...all].map(([name, by]) => ({ name, sites: [...by.values()] })).sort((a, b) => count(b) - count(a) || a.name.localeCompare(b.name)).slice(0, TAGS);
  };
  /** What draws the network: with system cards, the home's own explorer over every site's cards; else this
   *  network's own MndFlow, else the app the config names, over its pages. */
  const explorer = () => {
    const systems = store.systems();
    const home = store.site(config().url);
    const drawn = home?.state === "approved" && systems.get(home.id)?.explorer;
    if (drawn) return `${drawn}?system=${encodeURIComponent(files ? `${config().url}api/system` : "/api/system")}`;
    const own = store.site("mndflow");
    const at = own?.state === "approved" && own.app.startsWith(config().url) ? own.app : open() ? config().explorer : undefined;
    return at && (systems.size ? `${at}?system=${encodeURIComponent(`${config().url}api/system`)}` : `${at}?network=${encodeURIComponent(config().url)}`);
  };
  const told = { joined: (e) => `${e.site.title} joined`, added: (e) => `${e.count === 1 ? e.title : `${e.count} new pages`} on ${e.site.title}`,
                 updated: (e) => `${e.count === 1 ? e.title : `${e.count} pages`} updated on ${e.site.title}`, post: (e) => e.title };
  const answers = {
    "/api/search": search,
    "/api/mndsearch": search,   // the path mndsite's first search service answered at
    "/api/network": () => ({ version: 1, title: config().title, description: config().description, url: config().url, join: config().join, ...(explorer() && { explorer: explorer() }), sites: shown() }),
    "/api/activity": (q) => ({ version: 1, activity: activity(q) }),
    "/api/tags": () => ({ version: 1, tags: tags() }),
    "/api/charts": () => ({ version: 1, charts: store.charts().map((c) => ({ title: c.title, text: c.text, url: c.url, page: c.page, site: site_of(c) })) }),
    "/api/system": (q) => {
      const system = part_of(network_system(config(), store.sites("approved"), store.systems(), { pages: pages_read(), ...(files && { page_file }) }), { relations: q.get("relations"), near: q.get("near") });
      if (!system) throw new Refused("There is no such card", 404);
      return system;
    },
    "/api/pages": (q) => {
      if (!q.has("site")) return results(store.pages());
      const site = store.site(q.get("site") ?? "");
      if (site?.state !== "approved") throw new Refused("There is no such site", 404);
      return site_pages(site, pages_read().filter((p) => p.site === site.id), store.systems().get(site.id), store.known(site.id));
    },
    "/api/model": () => model_of(config(), store.sites("approved"), store.pages()),
    "/feed.json": (q) => ({ version: "https://jsonfeed.org/version/1.1", title: config().title, home_page_url: config().url, feed_url: `${config().url}feed.json`,
      items: activity(q).map((e) => ({ id: `${e.url}#${e.kind}-${e.at}`, url: e.url, title: told[e.kind](e), content_text: e.summary ?? told[e.kind](e), date_published: e.at })) }),
  };
  return { answers, explorer };
}

/** The file one site's pages are in, beside the rest. */
export const page_file = (name) => `pages-${name}`;
