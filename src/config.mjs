/** **The one file an index is set up by**: `mnd.yaml`, a title and a list of sites. Everything has a
 *  default, and a host's environment wins over the file, so the same folder runs here and deployed. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { isMap, isSeq, parse, parseDocument } from "yaml";

export const CONFIG = "mnd.yaml";
/** What the tools write, beside the config and ignored by Git: the built sites, the index, the keys. */
export const WORK = ".mnd";

const JOIN = ["approve", "open", "closed"];
const ACCESS = ["public", "private"];
/** The lists a site may be in, and what each calls it. */
/** Hosts that give each owner a name before theirs. */
const SHARED = /\.(github|gitlab)\.io$|\.(pages\.dev|netlify\.app|vercel\.app|onrender\.com|fly\.dev)$/;
const LISTS = { projects: "project", studies: "study", sites: "site" };
const KEYS = ["title", "description", "url", "port", "home", ...Object.keys(LISTS), "join", "trust", "access", "explorer"];
/** Names the server answers itself. */
const TAKEN = ["api", "-", "health", "feed.json"];

export const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
export const is_web = (s) => /^https?:\/\//i.test(s);

/** A site's address in one form: no query or hash, one slash at its end. */
export function site_address(text) {
  let url;
  try { url = new URL(String(text).trim()); } catch { throw new Error(`"${text}" is not a web address. It should look like https://example.org/`); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error(`${text}: only plain http and https addresses can be used`);
  url.search = url.hash = "";
  url.pathname = url.pathname.replace(/\/(index\.html|mnd\.json)$/, "/").replace(/\/*$/, "/");
  return url.href;
}

/** A name for an address: its last folder, else its host (`kotulc.github.io/mndmap/` is `mndmap`, `kotulc.github.io` is `kotulc`, `mndspace.io` is `mndspace`). */
export function name_of(address) {
  const url = new URL(address);
  const last = url.pathname.split("/").filter(Boolean).at(-1);
  return slug(last ? decodeURIComponent(last) : url.hostname.replace(/^www\./, "").replace(SHARED, "").replace(/(.)\.[a-z]+$/, "$1")) || "site";
}

/** One entry of a list: a folder or address, or a mapping whose `at` is one and whose other keys win.
 *  `live` is the published address of a folder, used where the folder is not, or for any but the home with `published`. */
function entry(item, kind, dir, published = false) {
  const said = typeof item === "string" ? { at: item } : item;
  if (!said || typeof said.at !== "string") throw new Error(`${CONFIG}: each site needs an address or a folder, as text or as "at:"`);
  const { at, live, name, title, description, look } = said;
  if (look != null && !["home", "own"].includes(look)) throw new Error(`${CONFIG}: a site's "look" is home, the home site's, or own`);
  const own = { kind, title, description, live: live && site_address(live), ...(look === "own" && { look }) };
  if (is_web(at)) return { ...own, name: slug(name ?? name_of(site_address(at))), address: site_address(at) };
  const folder = resolve(dir, at);
  const called = slug(name ?? basename(folder));
  if (existsSync(folder) && !(published && own.live && kind !== "home")) return { ...own, name: called, folder };
  if (own.live) return { ...own, name: called, address: own.live };
  return { ...own, name: called, missing: at };
}

const one_of = (key, value, allowed) => {
  if (allowed.includes(value)) return value;
  throw new Error(`${CONFIG}: "${key}" is ${JSON.stringify(value)}, and can be ${allowed.join(", ")}`);
};

/** Where the host says it serves us, by the platforms that say. */
function hosted_at(env) {
  const at = env.MND_URL || env.RENDER_EXTERNAL_URL
    || (env.RAILWAY_PUBLIC_DOMAIN && `https://${env.RAILWAY_PUBLIC_DOMAIN}`)
    || (env.FLY_APP_NAME && `https://${env.FLY_APP_NAME}.fly.dev`);
  return at || undefined;
}

/** `published`: the network as it is on the web, its sites read at their `live` addresses though their folders are here. */
export function load_config(dir = ".", env = process.env, { published = false } = {}) {
  dir = resolve(dir);
  const file = join(dir, CONFIG);
  const raw = existsSync(file) ? parse(readFileSync(file, "utf8")) ?? {} : {};
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error(`${CONFIG}: it should hold "key: value" lines`);
  const odd = Object.keys(raw).find((k) => !KEYS.includes(k));
  if (odd) throw new Error(`${CONFIG}: there is no "${odd}" setting. It can hold ${KEYS.join(", ")}`);

  const port = Number(env.PORT || raw.port || 4200);
  const said = hosted_at(env) ?? raw.url;
  const url = said ? site_address(said) : `http://localhost:${port}/`;
  if (!published && new URL(url).pathname !== "/") throw new Error(`${CONFIG}: "url" is the index's own address, with no folder after the host`);

  const home = raw.home == null ? undefined : { ...entry(raw.home, "home", dir, published), home: true };
  const listed = Object.entries(LISTS).flatMap(([list, kind]) => {
    if (raw[list] != null && !Array.isArray(raw[list])) throw new Error(`${CONFIG}: "${list}" should be a list, one "- " line a site`);
    return (raw[list] ?? []).map((item) => entry(item, kind, dir, published));
  });
  const sites = [...(home ? [home] : []), ...listed];
  const names = new Set();
  for (const s of sites) {
    if (!s.name || TAKEN.includes(s.name)) throw new Error(`${CONFIG}: a site cannot be called "${s.name}". Give it another "name:"`);
    if (names.has(s.name)) throw new Error(`${CONFIG}: two sites are called "${s.name}". Give one another "name:"`);
    names.add(s.name);
    if (s.folder) Object.assign(s, { dir: built(dir, s), address: s.home ? url : `${url}${s.name}/` });
  }

  const local = ["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname);
  return {
    dir, file, port, url, sites,
    title: String(raw.title ?? "My network"), description: String(raw.description ?? ""),
    host: env.HOST || (local ? "127.0.0.1" : "0.0.0.0"),
    join: one_of("join", env.MND_JOIN || (raw.join ?? "approve"), JOIN),
    access: one_of("access", env.MND_ACCESS || (raw.access ?? "public"), ACCESS),
    trust: [raw.trust ?? []].flat().map(site_address),
    data: resolve(dir, env.MND_DATA || WORK),
    proxied: env.MND_TRUST_PROXY === "1" || !!(env.RENDER || env.FLY_APP_NAME || env.RAILWAY_PUBLIC_DOMAIN),
    explorer: raw.explorer === false ? undefined : String(raw.explorer ?? "https://kotulc.github.io/mndflow/"),
  };
}

/** The static files of a folder's site: what `mnd build` made of it, else the folder when it is a site as it stands. */
function built(dir, { name, folder }) {
  return [join(dir, WORK, "sites", name), folder].find((d) => existsSync(join(d, "index.html")));
}


// ── Changing the list ──

/** Put a site in the file's list, keeping its comments; returns the entry as it will be read. */
export function add_entry(dir, at, list = "projects") {
  dir = resolve(dir);
  const file = join(dir, CONFIG);
  const inside = is_web(at) ? site_address(at) : relative(dir, resolve(at)) || ".";
  const text = is_web(at) || inside.startsWith(".") || isAbsolute(inside) ? inside : `./${inside}`;
  if (!is_web(at) && !existsSync(resolve(at))) throw new Error(`${at}: there is no such folder. For a site on the web, give its whole address, with https://`);
  const added = entry(text, LISTS[list], dir);
  if (load_config(dir).sites.some((s) => s.name === added.name)) throw new Error(`"${added.name}" is in the list already`);
  const doc = parseDocument(existsSync(file) ? readFileSync(file, "utf8") : "title: My network\n");
  const held = doc.get(list);
  // One a line, though the list was written `[]`
  if (isSeq(held)) { held.flow = false; held.add(doc.createNode(text)); }
  else doc.set(list, doc.createNode([text]));
  writeFileSync(file, doc.toString());
  return added;
}

/** Take a site out of the file by its name; whether it was there. */
export function remove_entry(dir, name) {
  const file = join(resolve(dir), CONFIG);
  if (!existsSync(file)) return false;
  const doc = parseDocument(readFileSync(file, "utf8"));
  for (const [list, kind] of Object.entries(LISTS)) {
    const seq = doc.get(list);
    if (!isSeq(seq)) continue;
    const at = seq.items.findIndex((n) => entry(isMap(n) ? n.toJSON() : n.value, kind, resolve(dir)).name === name);
    if (at < 0) continue;
    seq.delete(at);
    writeFileSync(file, doc.toString());
    return true;
  }
  return false;
}
