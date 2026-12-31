import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { add_entry, load_config, remove_entry } from "../src/config.mjs";
import { read_system } from "../src/cards.mjs";
import { read_html } from "../src/html.mjs";
import { indexer } from "../src/indexer.mjs";
import { sessions } from "../src/keys.mjs";
import { get, is_inside, is_public } from "../src/net.mjs";
import { publish } from "../src/publish.mjs";
import { serve } from "../src/server.mjs";
import { open_store } from "../src/store.mjs";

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

/** An index over a pretend web: `web` holds each address's text. */
async function network({ yaml = "", web = {}, env = {}, files = {} } = {}) {
  const dir = folder({ "mnd.yaml": `title: Test\nurl: ${ME}\n${yaml}`, ...files });
  const config = load_config(dir, env);
  const store = open_store(":memory:");
  const fetcher = async (url) => web[url] === undefined ? null : { text: web[url], url, type: "text/html" };
  const index = indexer(store, config, { fetcher });
  index.sync(config);
  await index.refresh_all();
  const server = serve({ store, index, config: () => config, sessions: sessions(KEYS) });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  made.push(() => { server.close(); server.closeAllConnections(); });
  const at = `http://127.0.0.1:${server.address().port}`;
  const ask = (path, options) => fetch(at + path, { redirect: "manual", ...options });
  const post = (path, body, headers = {}) => ask(path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const owner = { authorization: `Bearer ${KEYS.admin}` };
  return { dir, config, store, index, web, at, ask, post, owner, search: async (q) => (await (await ask(`/api/search?q=${encodeURIComponent(q)}`)).json()).results };
}
const settled = () => new Promise((done) => setTimeout(done, 30));


test("a listed site is searched by title and words, in mndsite's contract", async () => {
  const base = "https://a.test/one/";
  const n = await network({ yaml: `projects: [${base}]`, web: mndsite(base) });
  const [hit] = await n.search("cranks turn");
  assert.equal(hit.url, `${base}guide/`);
  assert.deepEqual(hit.site, { name: "one", title: "Friend", url: base });
  assert.match(hit.summary, /crank/);
  assert.deepEqual(await n.search(""), []);
  assert.deepEqual(await n.search('" OR * NEAR( title:'), []);
  const answer = await n.ask("/api/search?q=crank");
  assert.equal(answer.headers.get("access-control-allow-origin"), "*");
  assert.equal((await n.ask("/api/mndsearch?q=crank")).status, 200);
});

test("a site made with anything else is read from its pages", async () => {
  const base = "https://plain.test/";
  const n = await network({ yaml: `projects: [${base}]`, web: {
    [base]: '<title>Plain</title><meta name="description" content="A plain site"><nav>menu</nav><p>Welcome &amp; hello <a href="/more.html">more</a><a href="https://else.test/">out</a>',
    [`${base}more.html`]: "<title>More</title><script>secretword</script><h1>More of it</h1><p>Zebras",
  } });
  assert.equal((await n.search("zebra"))[0].title, "More of it");
  assert.deepEqual(await n.search("secretword"), []);
  assert.deepEqual(await n.search("menu"), []);
  assert.equal(n.store.sites()[0].title, "Plain");
});

test("reading hostile HTML takes no longer for being hostile", () => {
  const from = Date.now();
  for (const part of ["<script", "<a href=", "<!--", "<svg>", "&#", "<a b='"]) read_html(part.repeat(200_000));
  assert.ok(Date.now() - from < 4000, `${Date.now() - from}ms`);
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
  for (const yaml of ["trust: https://hand.test/", "join: open"]) {
    const n = await network({ yaml, web });
    assert.equal((await n.post("/api/ping", { url: base })).status, 200);
    await settled();
    assert.equal((await n.search("walrus")).length, 1);
    await n.post("/-/api/block", { name: "made" }, n.owner);
    assert.deepEqual(await n.search("walrus"), []);
    assert.equal((await n.post("/api/ping", { url: base })).status, 403);
  }
  const shut = await network({ yaml: "join: closed", web });
  assert.equal((await shut.post("/api/ping", { url: base })).status, 403);
});

test("a site cannot put another's pages, or a script's address, in the index", async () => {
  const base = "https://sly.test/";
  const n = await network({ yaml: `projects: [${base}]`, web: mndsite(base, {
    pages: [{ name: "Bank", url: "https://bank.test/login" }, { name: "Js", url: "javascript:alert(1)" }, { name: "Up", url: "//bank.test/x" }, { name: { a: 1 }, url: "/ok" }, null],
    words: { "/ok": { text: { nested: "deep" } } }, charts: [{ url: "javascript:x", title: "Bad" }, { url: "/a.md", page: "/ok", title: "Good" }] }) });
  assert.deepEqual(n.store.pages().map((p) => [p.url, p.title]), [[`${base}ok/`, "Untitled"]]);
  assert.deepEqual((await (await n.ask("/api/charts")).json()).charts.map((c) => [c.url, c.page]), [[`${base}a.md`, `${base}ok/`]]);
});

test("activity tells of joining, new pages, changes and dated posts, once each", async () => {
  const base = "https://a.test/one/";
  const n = await network({ yaml: `projects: [${base}]`, web: mndsite(base) });
  const kinds = async () => (await (await n.ask("/api/activity")).json()).activity.map((e) => `${e.kind} ${e.count}`).sort();
  await n.index.refresh_all();
  assert.deepEqual(await kinds(), ["joined 1"]);
  Object.assign(n.web, mndsite(base, { words: { "/guide": "Turning it off" }, pages: [{ name: "Guide", url: "/guide" }, { name: "New", url: "/new" }, { name: "Post", url: "/post", published: "2026-01-02", facets: { tags: ["news"] } }] }));
  await n.index.refresh_all();
  assert.deepEqual(await kinds(), ["added 1", "joined 1", "post 1", "updated 1"]);
  const { activity } = await (await n.ask("/api/activity")).json();
  assert.deepEqual(activity.filter((e) => e.tags).map((e) => [e.title, e.tags]), [["Post", ["news"]]]);
  assert.equal((await (await n.ask("/feed.json")).json()).items.length, 4);
});

test("a site that cannot be read keeps its pages and says why", async () => {
  const base = "https://a.test/one/";
  const n = await network({ yaml: `projects: [${base}]`, web: mndsite(base) });
  n.web[`${base}site-meta.json`] = "{ broken";
  await n.index.refresh_all();
  assert.equal((await n.search("crank")).length, 1);
  assert.match(n.store.sites()[0].error, /does not read as JSON/);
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

test("an index on this machine is not read by the pages of other sites", async () => {
  const n = await network({ env: { HOST: "127.0.0.1" } });
  const from = async (origin) => (await n.ask("/api/network", { headers: { origin } })).headers.get("access-control-allow-origin");
  assert.equal(await from("https://evil.test"), null);
  assert.equal(await from("http://localhost:3000"), "http://localhost:3000");
  assert.equal(await from("https://kotulc.github.io"), "https://kotulc.github.io");
  const status = await new Promise((done) => request(n.at, { path: "/", headers: { host: "evil.test" } }, (r) => { r.resume(); done(r.statusCode); }).end());
  assert.equal(status, 403);
});

test("a private network shows nothing without a key", async () => {
  const n = await network({ yaml: "access: private\nhome: ./home", files: { "home/index.html": "inside", "home/a.txt": "inside" } });
  for (const path of ["/", "/a.txt", "/-/", "/nothing"]) assert.equal((await n.ask(path)).status, 302, path);
  for (const path of ["/api/search?q=a", "/api/network", "/api/system", "/api/pages?site=x", "/api/pages", "/api/model", "/api/charts", "/api/tags", "/api/activity", "/feed.json", "/-/api/sites"]) {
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
  symlinkSync(join(n.dir, "secret.txt"), join(n.dir, "tool", "link.txt"));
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

test("only public addresses are read for others", async () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "169.254.169.254", "192.168.1.1", "100.64.0.1", "0.0.0.0", "::1", "::ffff:127.0.0.1", "fd00::1", "fe80::1", "2002:7f00:1::", "64:ff9b::7f00:1", "::"]) assert.equal(is_public(ip), false, ip);
  for (const ip of ["93.184.216.34", "2606:4700::1111"]) assert.equal(is_public(ip), true, ip);
  assert.ok(is_inside("http://localhost:3000/") && is_inside("http://wiki.local/") && is_inside("http://10.0.0.4/"));
  assert.ok(!is_inside("https://example.org/"));
  const n = await network({ yaml: "home: ./home", files: { "home/index.html": "home" } });
  await assert.rejects(get(`${n.at}/`), /not a public address/);
  await assert.rejects(get(`${n.at.replace("127.0.0.1", "localhost")}/`), /not a public address/);
  await assert.rejects(get("http://2130706433/"), /not a public address/);
  await assert.rejects(get("http://169.254.169.254/", { inside: true }), /not a public address/);
  assert.equal((await get(`${n.at}/`, { inside: true })).text, "home");
  await assert.rejects(get(`${n.at}/`, { inside: true, limit: 2 }), /larger/);
});

test("the network is a model of sites, folders and the links between them", async () => {
  const [a, b] = ["https://a.test/", "https://b.test/"];
  const n = await network({ yaml: `projects: [{ at: "${a}", name: a }, { at: "${b}", name: b }]`, web: {
    ...mndsite(a, { title: "A", pages: [{ name: "One", url: "/x/one", links: ["/x/two", `${b}guide`] }, { name: "Two", url: "/x/two" }] }), ...mndsite(b, { title: "B" }) } });
  const { graph } = await (await n.ask("/api/model")).json();
  const name = (id) => graph.blocks[id].name;
  assert.deepEqual(Object.values(graph.edges).map((e) => [name(e.from), name(e.to)]).sort(), [["A", "B"], ["One", "Two"]]);
  for (const block of Object.values(graph.blocks)) if (block.parent) assert.ok(graph.blocks[block.parent]);
});

test("the list is changed in place, and its mistakes are named", () => {
  const dir = folder({ "mnd.yaml": "title: T\n# keep me\nprojects:\n  - https://a.test/one/ # and me\n", "mine/index.html": "x" });
  add_entry(dir, "https://b.test/two");
  add_entry(dir, join(dir, "mine"));
  assert.deepEqual(load_config(dir, {}).sites.map((s) => s.name), ["one", "two", "mine"]);
  assert.throws(() => add_entry(dir, "https://c.test/two/"), /in the list already/);
  assert.throws(() => add_entry(dir, "example.org"), /whole address, with https/);
  assert.ok(remove_entry(dir, "two"));
  assert.equal(remove_entry(dir, "two"), false);
  assert.match(readFileSync(join(dir, "mnd.yaml"), "utf8"), /# keep me[\s\S]*# and me/);
  const bad = (yaml) => () => load_config(folder({ "mnd.yaml": yaml }), {});
  assert.throws(bad("projcts: []"), /no "projcts" setting/);
  assert.throws(bad("join: maybe"), /approve, open, closed/);
  assert.throws(bad("projects: https://a.test/"), /should be a list/);
  assert.throws(bad("projects: [{ at: https://a.test/, name: api }]"), /cannot be called "api"/);
});

test("where it is deployed comes from the host, and a missing folder from its live address", () => {
  const dir = folder({ "mnd.yaml": "projects:\n  - { at: ../nowhere, live: https://a.test/live/ }\n  - ../lost\n" });
  const config = load_config(dir, { RENDER_EXTERNAL_URL: "https://x.onrender.com", PORT: "10000" });
  assert.deepEqual([config.url, config.port, config.host], ["https://x.onrender.com/", 10000, "0.0.0.0"]);
  assert.equal(load_config(dir, {}).host, "127.0.0.1");
  assert.equal(config.sites[0].address, "https://a.test/live/");
  assert.equal(config.sites[1].missing, "../lost");
});

/** A `system.json` from card files, as a site writes it. */
const cards = (files, more) => ({ ...read_system(Object.entries(files).map(([name, text]) => ({ name: `${name}.md`, text }))), ...more });

test("every site's cards are one system, joined where they name each other", async () => {
  const [a, b] = ["https://a.test/", "https://b.test/shop/"];
  const n = await network({ yaml: `home: ${ME}\nprojects: [${a}, ${b}]`, web: {
    ...mndsite(ME, { title: "Hub", system: cards({ hub: "description: The hub\nuses: Till", till: "# Till\ndescription: Takes money\npurpose: To be paid" }, { explorer: "cards/" }) }),
    ...mndsite(a, { title: "Till", system: cards({ till: "# Till\ndescription: Takes every payment", drawer: "# Drawer\ndescription: Holds coins\nuses: Vault" }) }),
    ...mndsite(b, { title: "Shop", system: cards({ vault: "# Vault\ndescription: Keeps it all" }) }) } });
  const got = await (await n.ask("/api/system")).json();
  const by = Object.fromEntries(got.cards.map((c) => [c.id, c]));
  assert.deepEqual(Object.keys(by).sort(), ["drawer", "hub", "shop", "till", "vault"]);
  assert.equal(by.till.description, "Takes every payment");
  assert.equal(by.till.purpose, "To be paid");
  assert.equal(by.till.url, a);
  assert.deepEqual([by.drawer.parent, by.vault.parent, by.shop.type], ["till", "shop", "site"]);
  assert.deepEqual(got.lines.map((l) => [l.from, l.label, l.to]).sort(), [["drawer", "uses", "vault"], ["hub", "uses", "till"]]);
  assert.equal((await (await n.ask("/api/network")).json()).explorer, `${ME}cards/?system=%2Fapi%2Fsystem`);
});

test("the home's relations are everyone's, and links between sites' pages are one", async () => {
  const [a, b] = ["https://a.test/", "https://b.test/"];
  const said = "# Relations\n\n## uses\ndescription: Works with it.\ncolor: blue\nalso: asks\n\n## links\ncolor: green\nfound in: page links\n";
  const home = read_system([{ name: "hub.md", text: "# Hub\ndescription: The hub\nrelations: asks Till" }, { name: "till.md", text: "# Till\ndescription: Takes money" }, { name: "relations.md", text: said }]);
  const n = await network({ yaml: `home: ${ME}\nprojects: [${a}, ${b}]`, web: {
    ...mndsite(ME, { title: "Hub", system: { ...home, explorer: "cards/" } }),
    ...mndsite(a, { title: "Till", pages: [{ name: "Guide", url: "/guide", links: [`${b}one/`, `${b}two/`] }, { name: "More", url: "/guide/more", links: ["/guide"] }] }),
    ...mndsite(b, { title: "Shop", pages: [{ name: "One", url: "/one", links: [] }], system: cards({ shelf: "# Shelf\ndescription: By the Till" }) }) } });
  const got = await (await n.ask("/api/system")).json();
  assert.deepEqual(got.lines.map((l) => [l.from, l.to, l.kind, l.type, l.ink?.colour, l.label]), [["hub", "till", "said", "uses", 7, "asks"], ["till", "b", "link", "links", 5, "2 links"]]);
  assert.deepEqual(got.legend.filter((r) => r.line).map((r) => r.name), ["uses", "links"]);
  assert.equal(got.legend.find((r) => r.name === "uses").text, "Works with it");
  const lines = async (q) => (await (await n.ask(`/api/system?${q}`)).json()).lines.map((l) => l.type);
  assert.deepEqual([await lines("relations=links"), await lines("near=shop")], [["links"], ["links"]]);
  // A relation asked for by its name brings every word the look counts as it, and its own legend row alone
  assert.deepEqual(await lines("relations=uses"), ["uses"]);
  assert.deepEqual((await (await n.ask("/api/system?relations=uses")).json()).legend.filter((r) => r.line).map((r) => r.line), ["uses"]);
  assert.equal((await n.ask("/api/system?near=nobody")).status, 404);
  // Each site's own pages, named in its card and read when asked for
  const { pages } = got.cards.find((c) => c.id === "till");
  assert.deepEqual([pages.count, pages.top.map((p) => p.name)], [2, ["Guide"]]);
  const own = await (await n.ask(`/api/${pages.at}`)).json();
  assert.deepEqual(own.cards.map((c) => [c.name, c.parent, c.page]), [["Guide", undefined, `${a}guide/`], ["More", "guide", `${a}guide/more/`]]);
  assert.deepEqual(own.lines, [{ from: "guide-more", to: "guide", label: "", kind: "link" }]);
});

test("a site published many times in a day is one piece of news, counting each page once", async () => {
  const base = "https://a.test/one/";
  const n = await network({ yaml: `projects: [${base}]`, web: mndsite(base) });
  const publish = async (words, pages = [{ name: "Guide", url: "/guide", desc: "How it works" }]) => { Object.assign(n.web, mndsite(base, { words, pages })); await n.index.refresh_all(); };
  const both = [{ name: "Guide", url: "/guide", desc: "How it works" }, { name: "New", url: "/new", desc: "" }];
  await publish({ "/guide": "Second" });
  await publish({ "/guide": "Third" });
  await publish({ "/guide": "Third", "/new": "First" }, both);
  // A page new today is not news again when it changes
  await publish({ "/guide": "Fourth", "/new": "Second" }, both);
  const { activity } = await (await n.ask("/api/activity")).json();
  assert.deepEqual(activity.map((e) => `${e.kind} ${e.count}`).sort(), ["added 1", "joined 1", "updated 1"]);
  assert.deepEqual(activity.filter((e) => e.pages).map((e) => [e.kind, e.pages.map((p) => p.title)]).sort(), [["added", ["New"]], ["updated", ["Guide"]]]);
});

test("a site that is a card inside the home's one card is that card, and its flow comes along", async () => {
  const a = "https://a.test/till/";
  const n = await network({ yaml: `home: ${ME}\nprojects: [${a}]`, web: {
    ...mndsite(ME, { title: "Hub", system: cards({ hub: "# Hub\ndescription: Holds them\ncontains: Till, Books", till: "# Till\ndescription: Takes money\noutputs: receipts", books: "# Books\ndescription: Counts\ninputs: receipts" }) }),
    ...mndsite(a, { title: "Till", system: cards({ till: "# Till\ndescription: Takes every payment\noutputs: receipts", drawer: "# Drawer\ndescription: Holds coins\npart of: Till" }) }) } });
  const got = await (await n.ask("/api/system")).json();
  assert.deepEqual(got.cards.map((c) => [c.id, c.parent, c.url]), [["books", "hub", undefined], ["hub", undefined, undefined], ["till", "hub", a], ["drawer", "till", undefined]]);
  assert.deepEqual(got.flow.map((l) => [l.from, l.label, l.to]), [["till", "receipts", "books"]]);
  assert.equal(got.home, undefined);
});

test("a drawing of the network opens inside the home's card, and a card's presentation is a page of its own site", async () => {
  const [a, b] = ["https://a.test/", "https://b.test/"];
  const n = await network({ yaml: `home: ${ME}\nprojects: [${a}, ${b}]`, web: {
    ...mndsite(ME, { title: "Hub", system: cards({ hub: "# Hub\ndescription: Holds them\ncontains: Till", till: "# Till\ndescription: Takes money" }) }),
    ...mndsite(a, { title: "Till", system: cards({ till: "# Till\ndescription: Takes every payment\npresentation: https://a.test/talk/" }) }),
    ...mndsite(b, { title: "Shop", system: cards({ shelf: "# Shelf\ndescription: Holds goods\npresentation: https://elsewhere.test/talk/" }) }) } });
  const got = await (await n.ask("/api/system")).json();
  assert.equal(got.home, "hub");
  assert.deepEqual(Object.fromEntries(got.cards.filter((c) => c.deck).map((c) => [c.id, c.deck])), { till: `${a}talk/` });
});

test("where the home defines no relations, those of its sites are used", async () => {
  const a = "https://a.test/";
  const own = read_system([{ name: "till.md", text: "# Vault\ndescription: Holds money\nguards: Coins" }, { name: "coins.md", text: "# Coins\ndescription: Money" }, { name: "relations.md", text: "## guards\ndescription: Keeps it safe.\ncolor: pink" }]);
  const n = await network({ yaml: `projects: [${a}]`, web: mndsite(a, { title: "Till", system: { ...own, explorer: "cards/" } }) });
  const got = await (await n.ask("/api/system")).json();
  assert.deepEqual(got.legend.filter((r) => r.line), [{ name: "guards", line: "guards", text: "Keeps it safe", ink: { colour: 6 } }]);
});

test("a site's cards are taken as text, and cannot reach past it", async () => {
  const base = "https://sly.test/";
  const card = (id, more) => ({ id, name: id, inputs: [], ...more });
  const n = await network({ yaml: `projects: [${base}]`, web: mndsite(base, { system: { version: 1, explorer: "https://evil.test/", cards: [
    card("a", { url: "javascript:alert(1)", page: "https://evil.test/x", icon: "nope", ink: { colour: "red;}" }, parent: "b", secret: 1, inputs: [{ x: 1 }, "ok"] }), card("b", { parent: "a", page: "x/" }), card("<b>"), null, { id: "c" }],
    lines: [{ from: "a", to: "nobody" }, { from: "a", to: "b", kind: "odd", label: { a: 1 } }] } }) });
  const { cards: got, lines } = await (await n.ask("/api/system")).json();
  const a = got.find((c) => c.id === "a");
  for (const k of ["url", "page", "secret"]) assert.equal(a[k], undefined, k);
  assert.deepEqual([a.icon, a.inputs], ["role_leaf", ["ok"]]);
  assert.equal(got.find((c) => c.id === "b").page, `${base}x/`);
  assert.equal(got.length, 3);
  assert.deepEqual(lines, []);
  assert.equal(n.store.systems().values().next().value.explorer, undefined);
});

test("every page is listed site by site, in each site's own order as it is now", async () => {
  const page = (name, desc = "", shows) => ({ name, url: `/${name.toLowerCase()}`, desc, shows });
  const web = { ...mndsite("https://a.test/one/", { title: "One", pages: [page("Start"), page("Guide"), page("About")] }), ...mndsite("https://a.test/two/", { title: "Two" }) };
  const n = await network({ yaml: "projects: [https://a.test/one/, https://a.test/two/]", web });
  const listed = async () => (await (await n.ask("/api/pages")).json()).results.map((r) => `${r.site.title}: ${r.title}`);
  assert.deepEqual(await listed(), ["One: Start", "One: Guide", "One: About", "Two: Guide"]);
  // Changed, moved and added pages stand where the site has them
  web["https://a.test/one/site-meta.json"] = JSON.stringify({ pages: [page("About"), page("Start", "Changed"), page("New"), page("Guide")] });
  await n.index.refresh_all();
  assert.deepEqual(await listed(), ["One: About", "One: Start", "One: New", "One: Guide", "Two: Guide"]);
  // What a page holds is told, and is no news of it
  const news = async () => JSON.stringify((await (await n.ask("/api/activity")).json()).activity);
  const before = await news();
  web["https://a.test/one/site-meta.json"] = JSON.stringify({ pages: [page("About", "", ["image", "image", "<b>", 4]), page("Start", "Changed"), page("New"), page("Guide")] });
  await n.index.refresh_all();
  assert.deepEqual((await (await n.ask("/api/pages")).json()).results.map((r) => r.shows), [["image"], undefined, undefined, undefined, undefined]);
  assert.equal(await news(), before);
  assert.equal((await n.ask("/api/pages?site=none")).status, 404);
});

test("a site's pages keep their lengths, and are read without them", async () => {
  const base = "https://a.test/one/";
  const web = mndsite(base);
  web[`${base}pages.json`] = JSON.stringify({ version: 1, title: "One", cards: [{ id: "guide", name: "Guide", page: "guide/", size: 400 }, { id: "bad", page: "bad/", size: -1 }, { id: "no" }] });
  const n = await network({ yaml: `projects: [${base}]`, web });
  const { cards } = await (await n.ask("/api/pages?site=one")).json();
  assert.equal(cards.find((c) => c.name === "Guide").size, 400);
  web[`${base}pages.json`] = "{ broken";
  await n.index.refresh_all();
  const again = await (await n.ask("/api/pages?site=one")).json();
  assert.equal(again.cards.length, 1);
});

test("an index without a server is files at the same addresses, and tells what is new when it is written again", async () => {
  const HOME = "https://me.github.io/", SHOP = `${HOME}shop/`;
  const dir = folder({ "mnd.yaml": `title: Mine\nurl: ${HOME}\nhome: { at: ./home, name: me }\nprojects:\n  - { at: ./shop, live: "${SHOP}" }\n`, "shop/readme.md": "", "home/readme.md": "", "site/index.html": "<title>Mine</title>",
    ...Object.fromEntries(Object.entries(mndsite("", { title: "Mine" })).map(([name, text]) => [`site/${name}`, text])) });
  const config = load_config(dir, {}, { published: true });
  config.sites[0].dir = join(dir, "site");
  assert.equal(config.sites[1].address, SHOP);
  assert.equal(config.sites[1].folder, undefined);
  let web = mndsite(SHOP, { title: "Shop" });
  const fetcher = async (url) => web[url] === undefined ? null : { text: web[url], url, type: "text/html" };
  const read = (path) => JSON.parse(readFileSync(join(dir, "site", path), "utf8"));
  assert.deepEqual((await publish(config, join(dir, "site"), { fetcher })).failed, []);
  const { all, results } = read("api/search");
  assert.equal(all, true);
  assert.deepEqual(results.map((r) => [r.url, r.text]), [[`${HOME}guide/`, "Turning the crank"], [`${SHOP}guide/`, "Turning the crank"]]);
  assert.equal(read("api/pages-shop").cards.length, 1);
  assert.equal(read("api/system").cards.find((c) => c.name === "Shop").pages.at, "pages-shop");
  assert.deepEqual(read("api/network").sites.map((s) => s.name), ["me", "shop"]);
  assert.equal(read("api/network").join, "closed");

  web = mndsite(SHOP, { title: "Shop", pages: [{ name: "Guide", url: "/guide" }, { name: "Prices", url: "/prices" }] });
  await publish(config, join(dir, "site"), { fetcher });
  assert.ok(read("api/activity").activity.some((e) => e.kind === "added" && e.title === "Prices"));
  // A site out of reach stays as it was
  web = {};
  const { failed } = await publish(config, join(dir, "site"), { fetcher });
  assert.deepEqual(failed.map((f) => [f.name, f.held]), [["shop", true]]);
  assert.equal(read("api/search").results.length, 3);
  await assert.rejects(publish({ ...config, access: "private" }, dir, { fetcher }), /needs a server/);
});

test("a site is named by its owner's name on a shared host, and may keep its own look", () => {
  const { sites } = load_config(folder({ "mnd.yaml": "projects:\n  - https://me.github.io/\n  - { at: https://shop.test/, look: own }\n" }), {});
  assert.deepEqual(sites.map((s) => [s.name, s.look]), [["me", undefined], ["shop", "own"]]);
  assert.throws(() => load_config(folder({ "mnd.yaml": "projects:\n  - { at: https://shop.test/, look: loud }\n" }), {}), /look/);
});
