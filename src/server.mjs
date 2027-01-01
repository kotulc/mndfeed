/** **The one address of the network**: its sites, the answers their pages ask for, and the owner's page.
 *
 *    /                     the home site, or the network's own page
 *    /<name>/              a site built in a folder here
 *    /-/  /-/admin         the network's page, and the owner's
 *    /api/…                what sites ask (docs/api.md)
 */
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { answers_of, asked_locally, go, host_of, json, local_readers, Refused, send, send_file, TYPES } from "mndhub";

const UI = fileURLToPath(new URL("../ui/", import.meta.url));
/** The index's own pages run its own files and nothing else, and no other page may hold them. */
const OWN = { "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' https: data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" };

/** How often one address may ask, a minute. */
const LIMITS = { search: 240, ping: 20, login: 10 };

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

export function serve({ store, index, members, config: current, sessions, log = () => {} }) {
  const limit = limiter();
  const config = () => current();
  const secure = () => config().address.startsWith("https:");
  const open = () => config().access === "public";

  const local = () => config().host === "127.0.0.1";
  /** Whose pages may read the answers: anyone's of a public network, but of one on this machine only this
   *  machine's and the explorer's, so no page visited in the same browser can look through it. */
  const readers = (request) => {
    if (!open()) return {};
    if (!local()) return { "access-control-allow-origin": "*" };
    return local_readers(request, config().explorer);
  };

  const { answers, explorer } = answers_of(store, config);

  // ── What the owner does ──
  const named = (said) => store.site(String(said.name ?? "")) ?? (() => { throw new Refused("There is no such site", 404); })();
  const listed = (s) => { if (s.source === "config") throw new Refused("This site is in mnd.yaml. Take it out there", 409); return s; };
  const deeds = {
    add: (said) => { let site; try { site = members.add(String(said.url ?? "")); } catch (error) { throw new Refused(error.message); } void index.refresh(site); },
    approve: (said) => { const s = named(said); store.set(s.id, { state: "approved" }); void index.refresh(s); },
    block: (said) => store.set(listed(named(said)).id, { state: "blocked" }),
    remove: (said) => store.remove(listed(named(said)).id),
    refresh: (said) => index.refresh(named(said)),
  };
  const managed = () => ({ title: config().title, url: config().address, join: config().join, access: config().access, explorer: explorer(),
    sites: store.sites().map((s) => ({ name: s.name, title: s.title || s.name, url: s.address, source: s.source, state: s.state, pages: store.counts().get(s.id).pages, read: s.read, error: s.error })) });

  async function answer(request, reply) {
    const { method } = request;
    const url = new URL(request.url.replace(/^\/+/, "/"), "http://index");
    let path;
    try { path = decodeURIComponent(url.pathname); } catch { throw new Refused("That address does not read"); }
    if (path.includes("\0") || path.includes("//")) throw new Refused("There is no page here", 404);
    const reads = method === "GET" || method === "HEAD";
    // A name made to point at this machine is not this index
    if (local() && !asked_locally(request, host_of(config().address, "hostname"))) throw new Refused("Not at this address", 403);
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
      const told_ = await members.ping((await body_of(request)).url);
      return json(reply, told_.state === "pending" ? 202 : 200, told_);
    }

    if (!reads) {
      // Only from the index's own pages, or by key: another site's page cannot do anything here
      const from = request.headers.origin;
      if (method !== "POST" || !path.startsWith("/-/api/")) throw new Refused("Not that way", 405);
      if (!bearer && ![request.headers.host, host_of(config().address)].includes(host_of(from))) throw new Refused("Not from there", 403);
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
    if (asset) return send_file(request, reply, UI, asset, OWN);
    if (!open() && !role && path !== "/-/login") {
      if (path.startsWith("/api/") || path.startsWith("/-/api/") || path === "/feed.json") throw new Refused("This network is private. Sign in, or send its key", 401);
      return go(reply, `/-/login?next=${encodeURIComponent(url.pathname + url.search)}`);
    }
    if (path === "/-/api/sites") { if (role !== "admin") throw new Refused("Sign in first", 401); return json(reply, 200, managed()); }
    if (path === "/-") return go(reply, "/-/");
    if (own) {
      if (own[1] === "admin" && role !== "admin") return go(reply, "/-/login?next=%2F-%2Fadmin");
      return send_file(request, reply, UI, `${own[1] ?? "network"}.html`, OWN);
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
    if (!root) return path === "/" ? send_file(request, reply, UI, "network.html", OWN) : send(reply, 404, "There is no page here", { "content-type": TYPES[".txt"] });
    if (site && path === `/${first}`) return go(reply, `/${encodeURIComponent(first)}/${url.search}`);
    if (await send_file(request, reply, root, site ? path.slice(first.length + 2) : path.slice(1), headers) === "folder") go(reply, `${url.pathname}/${url.search}`);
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
