/** The network's own page. Everything a site says is put in as text, never as HTML. */
const at = (id) => document.getElementById(id);
const get = async (path) => { const r = await fetch(path); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? "No answer"); return r.json(); };
const make = (tag, said = {}, ...held) => { const el = Object.assign(document.createElement(tag), said); el.append(...held.filter((x) => x != null)); return el; };
const web = (url) => /^https?:/i.test(url) ? url : "#";
const link = (url, text) => make("a", { href: web(url), textContent: text });
const dim = (...held) => make("p", { className: "dim" }, ...held);
const many = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;
const when = (iso) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const NEWS = { joined: () => "joined", added: (e) => many(e.count, "new page"), updated: (e) => `${many(e.count, "page")} updated`, post: () => "posted" };

const [net, news, drawn] = await Promise.all([get("/api/network"), get("/api/activity?limit=12"), get("/api/charts")]);
document.title = at("title").textContent = net.title;
at("description").textContent = net.description;
if (net.explorer) { at("explorer").href = web(net.explorer); at("explorer").hidden = false; }
at("sites").append(...net.sites.map((s) => make("li", { className: "card" }, make("strong", {}, link(s.url, s.title)), s.description ? make("p", { textContent: s.description }) : null, dim(s.updated ? many(s.pages, "page") : "Not read yet"))));
if (!net.sites.length) at("sites").append(dim("No sites yet. ", link(new URL("/-/admin", location), "Add the first")));
at("new").hidden = !news.activity.length;
at("activity").append(...news.activity.map((e) => make("li", {}, link(e.url, e.title), dim(`${e.title === e.site.title ? "" : `${e.site.title} · `}${NEWS[e.kind](e)} · ${when(e.at)}`))));
at("drawn").hidden = !drawn.charts.length;
at("charts").append(...drawn.charts.map((c) => make("li", {}, link(c.page, c.title), dim(c.text ? `${c.site.title} · ${c.text}` : c.site.title))));
at("join").hidden = net.join === "closed";
at("line").textContent = `network: ${net.url}`;
at("link").textContent = `<link rel="mnd-network" href="${net.url}">`;

let turn = 0;
let wait;
at("q").addEventListener("input", () => {
  clearTimeout(wait);
  const mine = ++turn;
  const q = at("q").value.trim();
  at("rest").hidden = !!q;
  if (!q) { at("results").replaceChildren(); at("said").textContent = ""; return; }
  wait = setTimeout(async () => {
    try {
      const { results } = await get(`/api/search?q=${encodeURIComponent(q)}`);
      if (mine !== turn) return;
      at("said").textContent = results.length ? "" : "Nothing found. Try fewer or shorter words.";
      at("results").replaceChildren(...results.map((r) => make("li", {}, link(r.url, r.title), dim(r.date ? `${r.site.title} · ${r.date}` : r.site.title), r.summary ? make("p", { textContent: r.summary }) : null)));
    } catch (error) { if (mine === turn) at("said").textContent = error.message; }
  }, 150);
});

at("ask").addEventListener("submit", async (e) => {
  e.preventDefault();
  at("asked").textContent = "Reading your site…";
  const r = await fetch("/api/ping", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: new FormData(e.target).get("url") }) });
  const said = await r.json().catch(() => ({}));
  at("asked").textContent = said.message ?? said.error ?? "No answer";
  at("asked").className = r.ok ? "" : "bad";
});
