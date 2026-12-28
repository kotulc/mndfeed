/** The owner's page: who is waiting, what is in, and what could not be read. */
const at = (id) => document.getElementById(id);
const make = (tag, said = {}, ...held) => { const el = Object.assign(document.createElement(tag), said); el.append(...held.filter((x) => x != null)); return el; };
const JOIN = { approve: "New sites wait here until you approve them.", open: "Any site that names this network is let in at once.", closed: "Only you can add sites." };

async function call(deed, said) {
  const r = await fetch(`/-/api/${deed}`, said && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(said) });
  if (r.status === 401) { location.href = "/-/login?next=%2F-%2Fadmin"; return new Promise(() => {}); }
  const got = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(got.error ?? "No answer");
  return got;
}

async function act(deed, said) {
  at("said").textContent = "";
  try { show(await call(deed, said)); } catch (error) { at("said").textContent = error.message; }
}

const button = (name, deed, site, first, sure) => make("button", { textContent: name, className: first ? "first" : "", ariaLabel: `${name}: ${site.title}`,
  onclick: () => { if (!sure || confirm(sure)) void act(deed, { name: site.name }); } });

function row(site) {
  const state = site.error ? make("p", { className: "bad", textContent: `Could not be read: ${site.error}` })
    : make("p", { className: "dim", textContent: site.state !== "approved" ? "" : site.read ? `${site.pages} pages · read ${new Date(site.read).toLocaleString()}` : "Being read" });
  const own = site.source !== "config";
  const deeds = site.state === "pending" ? [button("Approve", "approve", site, true), button("Block", "block", site)]
    : site.state === "blocked" ? [button("Let in", "approve", site), button("Forget", "remove", site)]
    : [button("Read again", "refresh", site), own ? button("Remove", "remove", site, false, `Remove ${site.title}?`) : null, own ? button("Block", "block", site, false, `Block ${site.title}? It cannot ask to join again.`) : null];
  return make("li", { className: "site" }, make("div", {}, make("strong", { textContent: site.title }), make("p", { className: "dim" }, make("a", { href: site.url, textContent: site.url })), state), make("div", { className: "deeds" }, ...deeds.filter(Boolean)));
}

function show(net) {
  at("title").textContent = net.title;
  at("how").textContent = `${JOIN[net.join]}${net.access === "private" ? " Only people with the reader key can see this network." : ""}`;
  const of = (state) => net.sites.filter((s) => s.state === state).map(row);
  for (const [state, list, section] of [["pending", "pending", "asking"], ["blocked", "blocked", "away"], ["approved", "sites"]]) {
    const rows = of(state);
    at(list).replaceChildren(...rows);
    if (section) at(section).hidden = !rows.length;
  }
}

at("add").addEventListener("submit", async (e) => { e.preventDefault(); await act("add", { url: new FormData(e.target).get("url") }); if (!at("said").textContent) e.target.reset(); });
at("out").addEventListener("click", async () => { await call("logout", {}); location.href = "/-/"; });
show(await call("sites"));
// A site just added is read in a moment
setInterval(async () => { if (!document.hidden) try { show(await call("sites")); } catch { /* the next turn may */ } }, 5000);
