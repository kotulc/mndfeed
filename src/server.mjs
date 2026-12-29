/** **The one address of the network**: its sites, the answers their pages ask for, and the owner's page.
 *
 *    /                     the home site, or the network's own page
 *    /<name>/              a site built in a folder here
 *    /-/  /-/admin         the network's page, and the owner's
 *    /api/…                what sites ask (docs/api.md)
 */
import { createReadStream } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Refused } from "./indexer.mjs";
import { model_of } from "./model.mjs";
import { network_system, part_of, site_pages } from "./system.mjs";

const UI = fileURLToPath(new URL("../ui/", import.meta.url));
/** The most tags told of, and pages named for each on one site. */
const TAGS = 1000;
const NAMED = 6;

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".avif": "image/avif", ".ico": "image/x-icon", ".mp4": "video/mp4",
  ".webm": "video/webm", ".pdf": "application/pdf", ".md": "text/markdown; charset=utf-8", ".yaml": "text/yaml; charset=utf-8", ".csv": "text/csv; charset=utf-8", ".woff2": "font/woff2", ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8", ".xml": "application/xml", ".wasm": "application/wasm" };
/** The index's own pages run its own files and nothing else, and no other page may hold them. */
const OWN = { "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' https: data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" };

/** How often one address may ask, a minute. */
const LIMITS = { search: 240, ping: 20, login: 10 };

const LOCAL = ["localhost", "127.0.0.1", "[::1]"];
const host_of = (address, part = "host") => { try { return new URL(address)[part]; } catch { return undefined; } };

function limiter() {
  let seen = new Map();
  setInterval(() => { seen = new Map(); }, 60_000).unref();
  return (kind, who) => {
    const key = `${kind} ${who}`;
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    if (n > LIMITS[kind]) throw new Refused("Too many requests. Wait a minute", 429);
  };
}

async function body_of(request) {
  if (!/^application\/json\b/i.test(request.headers["content-type"] ?? "")) throw new Refused("Send JSON, with content-type application/json", 415);
  let text = "";
  for await (const part of request.setEncoding("utf8")) { text += part; if (text.length > 8192) throw new Refused("That is too long", 413); }
  try { const said = JSON.parse(text); if (said && typeof said === "object") return said; } catch { /* told below */ }
  throw new Refused("That does not read as JSON");
}

export function serve({ store, index, config: current, sessions, log = () => {} }) {
  const limit = limiter();
  const config = () => current();
  const secure = () => config().url.startsWith("https:");
  const open = () => config().access === "public";

  const local = () => config().host === "127.0.0.1";
  /** Whose pages may read the answers: anyone's of a public network, but of one on this machine only this
   *  machine's and the explorer's, so no page visited in the same browser can look through it. */
  const readers = (request) => {
    if (!open()) return {};
    if (!local()) return { "access-control-allow-origin": "*" };
    const from = request.headers.origin;
    const mine = from && (LOCAL.includes(host_of(from, "hostname")) || host_of(from) === host_of(config().explorer));
    return { vary: "origin", ...(mine && { "access-control-allow-origin": from }) };
  };

  // ── What readers ask ──
  const shown = () => {
    const [counts, systems] = [store.counts(), store.systems()];
    return store.sites("approved").map((s) => ({ name: s.name, title: s.title || s.name, description: s.description, url: s.address, kind: s.kind,
      ...(s.icon && { icon: s.icon }), ...(s.repo && { repo: s.repo }), ...(s.app && { app: s.app }),
      pages: counts.get(s.id).pages, charts: counts.get(s.id).charts, cards: systems.get(s.id)?.cards.filter((c) => !c.outside).length ?? 0, joined: new Date(s.joined).toISOString(), ...(s.changed && { updated: new Date(s.changed).toISOString() }) }));
  };
  const site_of = (r) => ({ name: r.name, title: r.site_title || r.name, url: r.address });
  const number = (q, most, usual) => Math.max(1, Math.min(most, Math.trunc(Number(q.get("limit"))) || usual));
  const search = (q) => ({ version: 1, results: store.search(q.get("q") ?? "", { limit: number(q, 50, 20), site: q.get("site") ?? "" }).map((r) => ({
    url: r.url, title: r.title, site: site_of(r), summary: r.found.trim() || r.summary, ...(r.date && { date: r.date }), ...(r.tags !== "[]" && { tags: JSON.parse(r.tags) }) })) });
  const activity = (q) => store.activity(number(q, 100, 30), q.get("site") ?? "").map((e) => ({ kind: e.kind, title: e.title, url: e.url, ...(e.summary && { summary: e.summary }), count: e.count, at: new Date(e.at).toISOString(), site: site_of(e) }));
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
    if (drawn) return `${drawn}?system=${encodeURIComponent("/api/system")}`;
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
      const system = part_of(network_system(config(), store.sites("approved"), store.systems(), { pages: pages_read() }), { relations: q.get("relations"), near: q.get("near") });
      if (!system) throw new Refused("There is no such card", 404);
      return system;
    },
    "/api/pages": (q) => {
      const site = store.site(q.get("site") ?? "");
      if (site?.state !== "approved") throw new Refused("There is no such site", 404);
      return site_pages(site, pages_read().filter((p) => p.site === site.id), store.systems().get(site.id));
    },
    "/api/model": () => model_of(config(), store.sites("approved"), store.pages()),
    "/feed.json": (q) => ({ version: "https://jsonfeed.org/version/1.1", title: config().title, home_page_url: config().url, feed_url: `${config().url}feed.json`,
      items: activity(q).map((e) => ({ id: `${e.url}#${e.kind}-${e.at}`, url: e.url, title: told[e.kind](e), content_text: e.summary ?? told[e.kind](e), date_published: e.at })) }),
  };

  // ── What the owner does ──
  const named = (said) => store.site(String(said.name ?? "")) ?? (() => { throw new Refused("There is no such site", 404); })();
  const listed = (s) => { if (s.source === "config") throw new Refused("This site is in mnd.yaml. Take it out there", 409); return s; };
  const deeds = {
    add: (said) => { let site; try { site = index.add(String(said.url ?? "")); } catch (error) { throw new Refused(error.message); } void index.refresh(site); },
    approve: (said) => { const s = named(said); store.set(s.id, { state: "approved" }); void index.refresh(s); },
    block: (said) => store.set(listed(named(said)).id, { state: "blocked" }),
    remove: (said) => store.remove(listed(named(said)).id),
    refresh: (said) => index.refresh(named(said)),
  };
  const managed = () => ({ title: config().title, url: config().url, join: config().join, access: config().access, explorer: explorer(),
    sites: store.sites().map((s) => ({ name: s.name, title: s.title || s.name, url: s.address, source: s.source, state: s.state, pages: store.counts().get(s.id).pages, read: s.read, error: s.error })) });

  // ── Files ──
  async function file(request, reply, root, path, headers, missing = true) {
    const base = await realpath(root);
    const parts = path.split("/");
    const hidden = parts.some((p) => p.startsWith(".") && p !== ".well-known") || path.includes("\\");
    let real = hidden ? null : await realpath(join(base, ...parts)).catch(() => null);
    if (real && real !== base && !real.startsWith(base + sep)) real = null;
    let found = real && await stat(real);
    if (found?.isDirectory()) {
      if (!path.endsWith("/") && path) return "folder";
      real = await realpath(join(real, "index.html")).catch(() => null);
      found = real?.startsWith(base + sep) ? await stat(real) : null;
    } else if (!found && !hidden && !extname(path) && path) {
      real = await realpath(join(base, `${path.replace(/\/$/, "")}.html`)).catch(() => null);
      found = real?.startsWith(base + sep) ? await stat(real) : null;
    }
    if (!found?.isFile()) {
      if (!missing) return "none";
      const page = await readFile(join(base, "404.html")).catch(() => null);
      return void send(reply, 404, page ?? "There is no page here", { "content-type": page ? TYPES[".html"] : TYPES[".txt"], ...headers });
    }
    const tag = `"${found.size.toString(36)}-${Math.trunc(found.mtimeMs).toString(36)}"`;
    const about = { etag: tag, "cache-control": path.includes("_next/static/") ? "public, max-age=31536000, immutable" : "no-cache", ...headers };
    if (request.headers["if-none-match"] === tag) return void send(reply, 304, "", about);
    reply.writeHead(200, { ...safe, ...about, "content-type": TYPES[extname(real).toLowerCase()] ?? "application/octet-stream", "content-length": found.size });
    if (request.method === "HEAD") return void reply.end();
    createReadStream(real).on("error", () => reply.destroy()).pipe(reply);
  }

  const safe = { "x-content-type-options": "nosniff", "referrer-policy": "strict-origin-when-cross-origin" };
  const send = (reply, status, body, headers = {}) => { reply.writeHead(status, { ...safe, ...headers }); reply.end(reply.req.method === "HEAD" ? undefined : body); };
  const json = (reply, status, value, headers) => send(reply, status, JSON.stringify(value), { "content-type": "application/json", "cache-control": "no-store", ...headers });
  const go = (reply, to) => send(reply, 302, "", { location: to, "cache-control": "no-store" });

  async function answer(request, reply) {
    const { method } = request;
    const url = new URL(request.url.replace(/^\/+/, "/"), "http://index");
    let path;
    try { path = decodeURIComponent(url.pathname); } catch { throw new Refused("That address does not read"); }
    if (path.includes("\0") || path.includes("//")) throw new Refused("There is no page here", 404);
    const reads = method === "GET" || method === "HEAD";
    // A name made to point at this machine is not this index
    if (local() && ![...LOCAL, new URL(config().url).hostname].includes(host_of(`http://${request.headers.host}`, "hostname"))) throw new Refused("Not at this address", 403);
    // Behind a host's proxy, only the last address is the proxy's word. Searches go by the first, which a
    // reader could make up, since all it would win them is more searches
    const hops = config().proxied ? String(request.headers["x-forwarded-for"] ?? "").split(",").map((h) => h.trim()).filter(Boolean) : [];
    const who = hops.at(-1) ?? request.socket.remoteAddress;
    const reader = hops[0]?.slice(0, 60) ?? who;
    const cookie = /(?:^|;\s*)mnd_session=([^;]+)/.exec(request.headers.cookie ?? "")?.[1];
    const bearer = /^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1];
    if (bearer) limit("search", reader);
    const role = bearer ? sessions.role(bearer) : sessions.read(cookie);
    const shared = readers(request);

    if (path === "/health") return json(reply, 200, { ok: true });
    // A site's deploy tells of itself; it needs no key, since the site is then read to see what it says
    if (path === "/api/ping") {
      if (method === "OPTIONS") return send(reply, 204, "");
      if (method !== "POST") throw new Refused("Send a POST", 405);
      limit("ping", who);
      const told_ = await index.ping((await body_of(request)).url);
      return json(reply, told_.state === "pending" ? 202 : 200, told_);
    }

    if (!reads) {
      // Only from the index's own pages, or by key: another site's page cannot do anything here
      const from = request.headers.origin;
      if (method !== "POST" || !path.startsWith("/-/api/")) throw new Refused("Not that way", 405);
      if (!bearer && ![request.headers.host, new URL(config().url).host].includes(host_of(from))) throw new Refused("Not from there", 403);
      const said = await body_of(request);
      const deed = path.slice("/-/api/".length);
      if (deed === "login") {
        limit("login", who);
        const given = sessions.role(said.key);
        if (!given) throw new Refused("That key does not fit", 401);
        return json(reply, 200, { role: given }, { "set-cookie": `mnd_session=${sessions.make(given)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${sessions.seconds}${secure() ? "; Secure" : ""}` });
      }
      if (deed === "logout") return json(reply, 200, {}, { "set-cookie": "mnd_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0" });
      if (role !== "admin") throw new Refused("Sign in first", 401);
      if (!Object.hasOwn(deeds, deed)) throw new Refused("There is no such thing to do", 404);
      await deeds[deed](said);
      return json(reply, 200, managed());
    }

    const own = /^\/-\/(login|admin)?$/.exec(path);
    const asset = /^\/-\/([a-z]+\.(?:js|css|svg))$/.exec(path)?.[1];
    if (asset) return file(request, reply, UI, asset, OWN);
    if (!open() && !role && path !== "/-/login") {
      if (path.startsWith("/api/") || path.startsWith("/-/api/") || path === "/feed.json") throw new Refused("This network is private. Sign in, or send its key", 401);
      return go(reply, `/-/login?next=${encodeURIComponent(url.pathname + url.search)}`);
    }
    if (path === "/-/api/sites") { if (role !== "admin") throw new Refused("Sign in first", 401); return json(reply, 200, managed()); }
    if (path === "/-") return go(reply, "/-/");
    if (own) {
      if (own[1] === "admin" && role !== "admin") return go(reply, "/-/login?next=%2F-%2Fadmin");
      return file(request, reply, UI, `${own[1] ?? "network"}.html`, OWN);
    }

    if (Object.hasOwn(answers, path)) {
      if (path === "/feed.json" && await home_has(path)) { /* the home site's own feed is its own */ }
      else {
        if (path !== "/api/network") limit("search", reader);
        return json(reply, 200, answers[path](url.searchParams), { ...shared, "cache-control": open() ? "public, max-age=30" : "no-store" });
      }
    }
    if (path.startsWith("/api/")) throw new Refused("There is nothing here", 404);

    const [, first] = path.split("/");
    const site = config().sites.find((s) => !s.home && s.name === first && s.dir);
    const home = config().sites.find((s) => s.home && s.dir);
    const headers = open() ? shared : { "cache-control": "private, no-cache" };
    const root = site ? site.dir : home?.dir;
    if (!root) return path === "/" ? file(request, reply, UI, "network.html", OWN) : send(reply, 404, "There is no page here", { "content-type": TYPES[".txt"] });
    if (site && path === `/${first}`) return go(reply, `/${encodeURIComponent(first)}/${url.search}`);
    if (await file(request, reply, root, site ? path.slice(first.length + 2) : path.slice(1), headers) === "folder") go(reply, `${url.pathname}/${url.search}`);
  }

  const home_has = async (path) => {
    const home = config().sites.find((s) => s.home && s.dir);
    return !!home && !!(await stat(join(home.dir, path)).catch(() => null));
  };

  const server = createServer({ requestTimeout: 30_000, headersTimeout: 10_000, maxHeaderSize: 16_384 }, (request, reply) => {
    answer(request, reply).catch((error) => {
      const known = error instanceof Refused;
      if (!known) log(`${request.method} failed: ${error.stack ?? error}`);
      if (reply.headersSent) return reply.destroy();
      // What is left of a refused body is not read
      if (!request.complete) reply.setHeader("connection", "close");
      json(reply, known ? error.status : 500, { error: known ? error.message : "Something went wrong here" }, readers(request));
    });
  });
  return server;
}
