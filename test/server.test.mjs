import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { indexer, open_store } from "mndhub";
import { joining, stays } from "../src/join.mjs";
import { sessions } from "../src/keys.mjs";
import { serve } from "../src/server.mjs";
import { load_settings } from "../src/settings.mjs";

const made = [];
after(() => { for (const undo of made.reverse()) undo(); });
const folder = (files = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "mndfeed-"));
  made.push(() => rmSync(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, name)), { recursive: true }); writeFileSync(join(dir, name), text); }
  return dir;
};

const ME = "https://index.test/";
const KEYS = { admin: "admin-key-for-the-tests", reader: "reader-key-for-the-tests" };
const mndsite = (base, { network, pages = [{ name: "Guide", url: "/guide", desc: "How it works" }], words = { "/guide": "Turning the crank" }, title = "Friend", charts, system } = {}) => ({
  [`${base}mnd.json`]: JSON.stringify({ version: 1, title, network, charts, ...(system && { system: "/system.json" }) }),
  ...(system && { [`${base}system.json`]: JSON.stringify(system) }),
  [`${base}site-meta.json`]: JSON.stringify({ pages }),
  [`${base}search-index.json`]: JSON.stringify(words),
});

/** A server over a pretend web: `web` holds each address's text. */
async function network({ yaml = "", feed = "join: approve", web = {}, env = {}, files = {} } = {}) {
  const dir = folder({ "mnd.yaml": `title: Test\nfeed: { url: "${ME}"${feed && `, ${feed}`} }\n${yaml}`, ...files });
  const config = load_settings(dir, env);
  const store = open_store(":memory:");
  const fetcher = async (url) => web[url] === undefined ? null : { text: web[url], url, type: "text/html" };
  const index = indexer(store, config, { fetcher, stays: stays(() => config) });
  index.sync(config);
  await index.refresh_all();
  const members = joining(store, index, () => config, { fetcher });
  const server = serve({ store, index, members, config: () => config, sessions: sessions(KEYS) });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  made.push(() => { server.close(); server.closeAllConnections(); });
  const at = `http://127.0.0.1:${server.address().port}`;
  const ask = (path, options) => fetch(at + path, { redirect: "manual", ...options });
  const post = (path, body, headers = {}) => ask(path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const owner = { authorization: `Bearer ${KEYS.admin}` };
  return { dir, config, store, index, web, at, ask, post, owner, search: async (q) => (await (await ask(`/api/search?q=${encodeURIComponent(q)}`)).json()).results };
}
const settled = () => new Promise((done) => setTimeout(done, 30));


test("a search is answered to the pages of any site", async () => {
  const base = "https://a.test/one/";
  const n = await network({ yaml: `projects: [${base}]`, web: mndsite(base) });
  assert.equal((await n.search("crank")).length, 1);
  assert.equal((await n.ask("/api/search?q=crank")).headers.get("access-control-allow-origin"), "*");
  assert.equal((await n.ask("/api/system?near=nobody")).status, 404);
});

test("a site joins only by naming this index, waits for approval, and leaves by taking it back", async () => {
  const base = "https://friend.test/";
  const n = await network({ web: mndsite(base) });
  const refused = await n.post("/api/ping", { url: base });
  assert.equal(refused.status, 403);
  assert.match((await refused.json()).error, /network: https:\/\/index\.test\//);

  Object.assign(n.web, mndsite(base, { network: ME.slice(0, -1) }));
  const asked = await n.post("/api/ping", { url: base });
  assert.equal(asked.status, 202);
  assert.deepEqual(await n.search("crank"), []);
  assert.deepEqual((await (await n.ask("/api/network")).json()).sites, []);

  assert.equal((await n.post("/-/api/approve", { name: "friend" }, n.owner)).status, 200);
  await settled();
  assert.equal((await n.search("crank")).length, 1);

  Object.assign(n.web, mndsite(base));
  await n.index.refresh_all();
  assert.equal(n.store.sites().length, 0);
});

test("any site can join by a link on its first page; trust and open let it straight in; closed and blocked do not", async () => {
  const base = "https://hand.test/made/";
  const web = { [base]: `<title>Hand</title><link rel="mnd-network" href="${ME}"><p>Walrus` };
  for (const feed of ["join: approve, trust: 'https://hand.test/'", "join: open"]) {
    const n = await network({ feed, web });
    assert.equal((await n.post("/api/ping", { url: base })).status, 200);
    await settled();
    assert.equal((await n.search("walrus")).length, 1);
    await n.post("/-/api/block", { name: "made" }, n.owner);
    assert.deepEqual(await n.search("walrus"), []);
    assert.equal((await n.post("/api/ping", { url: base })).status, 403);
  }
  const shut = await network({ feed: "join: closed", web });
  assert.equal((await shut.post("/api/ping", { url: base })).status, 403);
});

test("only the owner's key manages, and only from the index's own pages", async () => {
  const n = await network();
  const add = { url: "https://new.test/" };
  assert.equal((await n.post("/-/api/add", add, { origin: n.at })).status, 401);
  assert.equal((await n.post("/-/api/add", add, { authorization: `Bearer ${KEYS.reader}` })).status, 401);
  assert.equal((await n.post("/-/api/login", { key: "wrong" }, { origin: n.at })).status, 401);
  const login = await n.post("/-/api/login", { key: KEYS.admin }, { origin: n.at });
  const set = login.headers.get("set-cookie");
  assert.match(set, /HttpOnly; SameSite=Lax; Max-Age=\d+; Secure/);
  const cookie = set.split(";")[0];
  assert.equal((await n.post("/-/api/add", add, { cookie, origin: "https://evil.test" })).status, 403);
  assert.equal((await n.post("/-/api/add", add, { cookie })).status, 403);
  assert.equal((await n.ask("/-/api/add", { method: "POST", headers: { cookie, origin: ME.slice(0, -1), "content-type": "text/plain" }, body: "{}" })).status, 415);
  assert.equal((await n.post("/-/api/add", add, { cookie, origin: ME.slice(0, -1) })).status, 200);
  assert.equal((await n.ask("/-/api/sites", { headers: { cookie: `${cookie}x` } })).status, 401);
  assert.equal((await n.ask("/-/admin")).headers.get("location"), "/-/login?next=%2F-%2Fadmin");
  assert.match((await n.ask("/-/login")).headers.get("content-security-policy"), /frame-ancestors 'none'/);
});

test("guessing keys is slowed down", async () => {
  const n = await network();
  const tries = [];
  for (let i = 0; i < 12; i++) tries.push((await n.post("/-/api/login", { key: "guess" }, { origin: ME.slice(0, -1) })).status);
  assert.equal(tries.at(-1), 429);
});

test("a server on this machine is not read by the pages of other sites", async () => {
  const n = await network({ env: { HOST: "127.0.0.1" } });
  const from = async (origin) => (await n.ask("/api/network", { headers: { origin } })).headers.get("access-control-allow-origin");
  assert.equal(await from("https://evil.test"), null);
  assert.equal(await from("http://localhost:3000"), "http://localhost:3000");
  assert.equal(await from("https://kotulc.github.io"), "https://kotulc.github.io");
  const status = await new Promise((done) => request(n.at, { path: "/", headers: { host: "evil.test" } }, (r) => { r.resume(); done(r.statusCode); }).end());
  assert.equal(status, 403);
});

test("a private network shows nothing without a key", async () => {
  const n = await network({ feed: "access: private", yaml: "home: ./home", files: { "home/index.html": "inside", "home/a.txt": "inside" } });
  for (const path of ["/", "/a.txt", "/-/", "/nothing"]) assert.equal((await n.ask(path)).status, 302, path);
  for (const path of ["/api/search?q=a", "/api/network", "/api/system", "/api/pages?site=x", "/api/pages", "/api/content", "/api/charts", "/api/tags", "/api/activity", "/feed.json", "/-/api/sites"]) {
    const answer = await n.ask(path);
    assert.equal(answer.status, 401, path);
    assert.equal(answer.headers.get("access-control-allow-origin"), null);
  }
  const reader = { authorization: `Bearer ${KEYS.reader}` };
  assert.equal(await (await n.ask("/", { headers: reader })).text(), "inside");
  assert.equal((await n.ask("/api/network", { headers: reader })).status, 200);
  assert.equal((await n.ask("/-/api/sites", { headers: reader })).status, 401);
});

test("a folder's site is served, and nothing outside it or hidden in it", async () => {
  const n = await network({ yaml: "home: ./home\nprojects: [./tool]", files: {
    "home/index.html": "home", "home/.env": "secret", "home/_next/static/x.js": "1", "tool/index.html": "<title>Tool</title>tool", "tool/deep/index.html": "deep", "secret.txt": "secret" } });
  // Windows lets only some accounts make a link
  try { symlinkSync(join(n.dir, "secret.txt"), join(n.dir, "tool", "link.txt")); } catch (error) { if (error.code !== "EPERM") throw error; }
  assert.equal(await (await n.ask("/")).text(), "home");
  assert.equal((await n.ask("/tool?a=1")).headers.get("location"), "/tool/?a=1");
  assert.equal((await n.ask("/tool/deep")).headers.get("location"), "/tool/deep/");
  assert.match(await (await n.ask("/tool/")).text(), /tool/);
  assert.match((await n.ask("/_next/static/x.js")).headers.get("cache-control"), /immutable/);
  const raw = (path) => new Promise((done) => request(n.at, { path }, (r) => { r.resume(); done(r); }).end());
  for (const path of ["/tool/../secret.txt", "/tool/%2e%2e/secret.txt", "/tool/..%2fsecret.txt", "/tool/..%5csecret.txt", "/.env", "/tool/link.txt", "/%00", "/%zz", "//evil.test/deep"]) {
    const r = await raw(path);
    assert.ok([400, 404].includes(r.statusCode), `${path} ${r.statusCode}`);
  }
  assert.equal((await n.search("deep")).length, 0);
  assert.equal(n.store.site("tool").title, "Tool");
});

test("where it is deployed comes from the host, and its members name the hub", () => {
  const config = load_settings(folder({ "mnd.yaml": "url: https://hub.test/\nhome: .\nprojects: [https://a.test/one/]\n" }), { RENDER_EXTERNAL_URL: "https://x.onrender.com", PORT: "10000" });
  assert.deepEqual([config.url, config.address, config.port, config.host], ["https://hub.test/", "https://x.onrender.com/", 10000, "0.0.0.0"]);
  assert.equal(load_settings(folder({ "mnd.yaml": "title: T\n" }), {}).host, "127.0.0.1");
  assert.throws(() => load_settings(folder({ "mnd.yaml": "feed: { join: maybe }\n" }), {}), /approve, open, closed/);
});
