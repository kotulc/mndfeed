/** **Every site's system cards as one system** (`/api/system`), which MndFlow's reader draws and any tool can
 *  read. The home's cards are the first layer. A site whose name is one of those cards is that card, with
 *  the site's own cards inside it; any other site is a card of its own. A card one site only names is
 *  the card of that name on another, so the lines run between sites, and pages of one that link to another join the two.
 *  The home's relations hold for all of them.
 *
 *  What a site says is taken field by field, at known lengths: nothing else of its file is kept. */
import { front, icon_of, ink_of, is_of, key, outline, related, SHOWN, slug, STANDARD, STATUS_ICON, system_of_pages } from "./cards.mjs";

/** How a line may have been worked out, for a relation to be found by. */
const FOUND = ["data", "mention", "link"];

const CARDS = 300;       // of one site
const LINES = 1200;
const WORDS = 8000;      // of one card's prose

const list = (v, most) => Array.isArray(v) ? v.slice(0, most) : [];
const str = (v, max = 300) => typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "";
const strs = (v, most = 40, max = 160) => list(v, most).map((x) => str(x, max)).filter(Boolean);
const prose = (v) => typeof v === "string" ? v.slice(0, WORDS) : "";
const id_of = (v) => typeof v === "string" && /^[\p{L}\p{N}_-]{1,120}$/u.test(v) ? v : "";
const web = (v) => typeof v === "string" && v.length < 2000 && /^https?:\/\//i.test(v) ? v : "";
const ink = (v) => v && typeof v === "object" ? "hue" in v ? ink_of(`hue ${v.hue}`) : ink_of(String(v.colour)) : undefined;
const some = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v));

/** A site's `system.json`, as the index keeps it; null when it is not one. `whole` makes an address of the
 *  site's own whole. */
export function system_of(raw, whole) {
  if (raw?.version !== 1 || !Array.isArray(raw.cards)) return null;
  const cards = [];
  const seen = new Set();
  for (const c of list(raw.cards, CARDS)) {
    const [id, name] = [id_of(c?.id), str(c?.name, 120)];
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    cards.push({ id, name, inputs: strs(c.inputs), outputs: strs(c.outputs), maintains: strs(c.maintains), tags: strs(c.tags, 20, 60),
      facts: list(c.facts, 30).map((f) => ({ name: str(f?.name, 60), value: str(f?.value, 600) })).filter((f) => f.name && f.value),
      body: prose(c.body), sections: list(c.sections, 30).map((s) => ({ title: str(s?.title, 160), body: prose(s?.body) })).filter((s) => s.title),
      icon: icon_of(str(c.icon, 60)) ?? "role_leaf",
      ...some({ type: str(c.type, 60), description: str(c.description, 600), purpose: str(c.purpose, 600), url: web(c.url), repo: web(c.repo),
        ink: ink(c.ink), status: Object.hasOwn(STATUS_ICON, String(c.status)) && c.status, parent: id_of(c.parent), outside: c.outside === true, page: typeof c.page === "string" && whole(c.page), deck: typeof c.deck === "string" && whole(c.deck) }) });
  }
  // A card inside one that is not there, or inside itself, is at the top
  const by = new Map(cards.map((c) => [c.id, c]));
  for (const c of cards) {
    const above = new Set([c.id]);
    for (let up = c; up.parent; up = by.get(up.parent)) if (!by.has(up.parent) || above.has(up.parent)) { delete up.parent; break; } else above.add(up.parent);
  }
  const lines = list(raw.lines, LINES).map((l) => ({ from: id_of(l?.from), to: id_of(l?.to), label: str(l?.label, 200), kind: ["said", "data", "mention", "link"].includes(l?.kind) ? l.kind : "said" }))
    .filter((l) => seen.has(l.from) && seen.has(l.to) && l.from !== l.to);
  const named = (rows) => list(rows, 40).map((r) => ({ name: str(r?.name, 60), ...some({ ink: ink(r?.ink), status: Object.hasOwn(STATUS_ICON, String(r?.status)) && r.status }) })).filter((r) => r.name);
  // Its rules for lines and faces, for when it is the home; the rows of its legend about lines are made again from them
  const relations = list(raw.relations, 40).map((r) => ({ name: str(r?.name, 60), ...some({ text: str(r?.text, 300), ink: ink(r?.ink) }), ...(strs(r?.words, 20, 60).length && { words: strs(r.words, 20, 60) }),
    ...(list(r?.found, 3).some((f) => FOUND.includes(f)) && { found: r.found.filter((f) => FOUND.includes(f)) }) })).filter((r) => r.name);
  // What passes between its cards, for a drawing of how they work
  const flow = list(raw.flow, LINES).map((l) => ({ from: id_of(l?.from), to: id_of(l?.to), label: str(l?.label, 200), kind: "data" })).filter((l) => seen.has(l.from) && seen.has(l.to) && l.from !== l.to && l.label);
  const show = Array.isArray(raw.show) ? SHOWN.filter((x) => raw.show.includes(x)) : undefined;
  return { cards, lines, ...(flow.length && { flow }), ...(relations.length && { relations }), ...(show && { show }), legend: named(list(raw.legend, 60).filter((r) => !r?.line)), tags: named(raw.tags).filter((t) => t.ink), ...some({ explorer: typeof raw.explorer === "string" && whole(raw.explorer), present: typeof raw.present === "string" && whole(raw.present) }) };
}


const bare = (url) => String(url ?? "").replace(/\/*$/, "");

/** One system of all: `sites` as the store gives them, `held` each one's own by its id, `pages` every page with its
 *  site's id and its links. */
export function network_system(config, sites, held, { pages = [] } = {}) {
  const cards = new Map();
  const lines = new Map();
  const flow = new Map();
  const [legend, tags] = [new Map(), new Map()];
  const home = sites.find((s) => s.address === config.url && held.has(s.id));
  const free = (own) => { let id = own; for (let n = 2; cards.has(id); n++) id = `${own}-${n}`; return id; };
  // One only named waits under an id of its own, so as not to take the card's it may turn out to be
  const put = (card) => { const id = free(card.outside ? `${card.id}.outside` : card.id); cards.set(id, { ...card, id }); return id; };
  // The home's first layer: its top cards, or where one holds all the rest, what that one holds
  const hub = home && front({ cards: held.get(home.id).cards.map((c) => ({ ...c, kids: held.get(home.id).cards.filter((k) => k.parent === c.id) })) });
  const top = (test) => [...cards.values()].find((c) => !c.parent && test(c)) ?? [...cards.values()].find((c) => hub && c.parent === hub && test(c));

  const take = (site, anchor) => {
    const own = held.get(site.id);
    const ids = new Map();
    const self = anchor && own.cards.find((c) => !c.parent && !c.outside && [site.title, site.name, cards.get(anchor).name].some((n) => key(n) === key(c.name)));
    for (const c of own.cards) {
      if (c === self) {
        // The site knows itself best; what it leaves out, the home may have said
        const said = cards.get(anchor);
        const kept = Object.fromEntries(Object.entries(c).filter(([k, v]) => !["id", "parent", "ink", "icon"].includes(k) && (Array.isArray(v) ? v.length : v)));
        cards.set(anchor, { ...said, ...kept, facts: [...said.facts, ...c.facts.filter((f) => !said.facts.some((o) => o.name === f.name))], ...(said.icon === "role_leaf" && { icon: c.icon }), ...(!said.ink && c.ink && { ink: c.ink }) });
        ids.set(c.id, anchor);
      } else ids.set(c.id, put(c));
    }
    for (const c of own.cards) {
      if (c === self) continue;
      const up = c.parent ? ids.get(c.parent) : c.outside ? undefined : anchor;
      const card = cards.get(ids.get(c.id));
      if (up) card.parent = up; else delete card.parent;
    }
    for (const l of own.lines) join(ids.get(l.from), ids.get(l.to), l);
    for (const l of own.flow ?? []) { const [from, to] = [ids.get(l.from), ids.get(l.to)]; flow.set(JSON.stringify([from, to, key(l.label)]), { ...l, from, to }); }
    for (const r of own.legend) if (!legend.has(key(r.name))) legend.set(key(r.name), r);
    for (const r of own.tags) if (!tags.has(key(r.name))) tags.set(key(r.name), r);
  };
  const join = (from, to, l) => {
    if (from === to) return;
    const had = lines.get(`${from}>${to}`);
    if (!had || had.kind === "mention" && l.kind !== "mention") lines.set(`${from}>${to}`, { ...l, from, to });
    else if (l.label && !had.label.split(", ").some((x) => key(x) === key(l.label))) had.label = [had.label, l.label].filter(Boolean).join(", ");
  };

  // Which card each site is, for the links between their pages
  const card_of = new Map();
  const self_of = (s) => top((c) => !c.outside && [s.title, s.name].some((n) => key(n) === key(c.name)))?.id;
  if (home) { take(home); card_of.set(home.id, self_of(home)); }
  for (const s of sites) {
    if (s === home || s.address === config.url) continue;
    const name = s.title || s.name;
    let anchor = top((c) => !c.outside && (key(c.name) === key(name) || key(c.name) === key(s.name) || [s.address, s.live].some((a) => a && bare(a) === bare(c.url))))?.id;
    if (anchor) Object.assign(cards.get(anchor), { url: s.address, ...(s.repo && { repo: s.repo }) });
    else anchor = put({ id: slug(s.name), name, type: "site", inputs: [], outputs: [], maintains: [], tags: [], facts: [], body: "", sections: [], icon: icon_of("web"), url: s.address,
      ...some({ description: s.description, repo: s.repo }) });
    if (held.has(s.id)) {
      take(s, anchor);
      // A site's presentation is its card's, where it names no other
      const { present } = held.get(s.id);
      if (present) cards.get(anchor).deck ??= present;
    }
    card_of.set(s.id, anchor);
  }

  // A card only named somewhere is the one of that name, wherever it is written: the nearest the top
  const depth = (c) => { let n = 0; for (let at = c; at.parent; at = cards.get(at.parent)) n++; return n; };
  const real = [...cards.values()].filter((c) => !c.outside).sort((a, b) => depth(a) - depth(b));
  const moved = new Map();
  const outside = new Map();
  for (const c of [...cards.values()].filter((x) => x.outside)) {
    const is = real.find((o) => key(o.name) === key(c.name))?.id ?? outside.get(key(c.name));
    cards.delete(c.id);
    if (!is) { const id = free(c.id.replace(/\.outside(-\d+)?$/, "")); cards.set(id, { ...c, id }); outside.set(key(c.name), id); }
    moved.set(c.id, is ?? outside.get(key(c.name)));
  }
  const within = (a, b) => { for (let at = a; at; at = cards.get(at)?.parent) if (at === b) return true; return false; };
  const all = [...lines.values()];
  lines.clear();
  for (const l of all) {
    const [from, to] = [moved.get(l.from) ?? l.from, moved.get(l.to) ?? l.to];
    if (!within(from, to) && !within(to, from)) join(from, to, l);
  }
  // Where nothing is said between two sites, the links between their pages are
  const by_length = [...sites].filter((s) => card_of.get(s.id)).sort((a, b) => b.address.length - a.address.length);
  const links = new Map();
  for (const p of pages) {
    const from = card_of.get(p.site);
    for (const url of from ? p.links : []) {
      const to = card_of.get(by_length.find((s) => url.startsWith(s.address) || s.live && url.startsWith(s.live))?.id);
      if (to && to !== from) links.set(`${from}>${to}`, { from, to, n: (links.get(`${from}>${to}`)?.n ?? 0) + 1 });
    }
  }
  for (const { from, to, n } of links.values()) {
    const had = lines.get(`${from}>${to}`) ?? lines.get(`${to}>${from}`);
    if (!had || had.kind === "mention") { if (had) lines.delete(`${had.from}>${had.to}`); join(from, to, { label: n > 1 ? `${n} links` : "links to", kind: "link" }); }
  }
  const own = home && held.get(home.id);
  // The home's relations; else those the sites define between them, else the standard ones
  const theirs = sites.flatMap((s) => held.get(s.id)?.relations ?? []);
  const rules = own?.relations ?? (theirs.length ? theirs.filter((r, i) => theirs.findIndex((o) => key(o.name) === key(r.name)) === i) : [...STANDARD]);
  const drawn = related([...lines.values()], rules);
  // Each site's pages stand in its card, by name until they are asked for
  const paged = new Map(sites.flatMap((s) => {
    const own = site_pages(s, pages.filter((p) => p.site === s.id), held.get(s.id));
    return own.cards.length ? [[card_of.get(s.id), { at: `pages?site=${encodeURIComponent(s.name)}`, ...outline(own) }]] : [];
  }));
  const out = [...cards.values()];
  // Where other sites stand beside the card that holds the home's, it opens inside that one
  const opens = hub && out.some((c) => !c.parent && !c.outside && c.id !== hub);
  return { version: 1, title: config.title, ...(config.description && { description: config.description }), ...(opens && { home: hub }), ...(paged.has(undefined) && { pages: paged.get(undefined) }),
    relations: rules, ...(own?.show && { show: own.show }),
    cards: out.map((c) => ({ ...c, ...(paged.has(c.id) && { pages: paged.get(c.id) }), kids: out.filter((k) => k.parent === c.id).map((k) => k.id) })), lines: drawn.lines, ...(flow.size && { flow: [...flow.values()].filter((l) => cards.has(l.from) && cards.has(l.to)) }), legend: [...legend.values(), ...drawn.legend], tags: [...tags.values()], notes: [] };
}


/** One site's pages as a system: its folders and pages, one inside the other, and the links between them. Those about
 *  its cards (`held`, its own system) are left out: they are cards already. */
export function site_pages(site, all, held) {
  const about = new Set((held?.cards ?? []).map((c) => bare(c.page?.replace(/#.*$/, ""))));
  // Its introduction, presentation and drawings are beside its explorer, in a folder of their own
  const beside = held?.explorer && bare(new URL("..", held.explorer).href);
  const own = beside && beside !== bare(site.address) ? beside : null;
  const pages = all.filter((p) => !about.has(bare(p.url)) && !(own && `${bare(p.url)}/`.startsWith(`${own}/`)));
  const at = (url) => url.startsWith(site.address) ? `/${url.slice(site.address.length)}` : url;
  const system = system_of_pages({ title: site.title || site.name, description: site.description, pages: pages.map((p) => ({ url: at(p.url), name: p.title, desc: p.summary, tags: p.tags, links: p.links.map(at) })) });
  for (const c of system.cards) if (c.page) c.page = new URL(c.page, site.address).href;
  return system;
}

/** A part of a system, as asked: only some relations (`embeds,builds`), or only what is `near` one card: it, what it holds,
 *  and what it works with. Null when there is no such card. */
export function part_of(system, { relations, near } = {}) {
  let { cards, lines } = system;
  if (relations) {
    // By a relation's name, which brings every word it goes by
    const asked = relations.split(",").map((r) => key(r)).filter(Boolean);
    lines = related(lines, system.relations.filter((r) => asked.includes(key(r.name)))).lines.filter((l) => l.type);
  }
  if (near) {
    const card = cards.find((c) => c.id === near) ?? cards.find((c) => key(c.name) === key(near));
    if (!card) return null;
    const by = new Map(cards.map((c) => [c.id, c]));
    const within = (c) => { for (let a = c; a; a = by.get(a.parent)) if (a.id === card.id) return true; return false; };
    const inside = new Set(cards.filter(within).map((c) => c.id));
    lines = lines.filter((l) => inside.has(l.from) || inside.has(l.to));
    const kept = new Set([...inside, ...lines.flatMap((l) => [l.from, l.to])]);
    cards = cards.filter((c) => kept.has(c.id)).map(({ parent, ...c }) => ({ ...c, ...(kept.has(parent) && { parent }), kids: c.kids.filter((k) => kept.has(k)) }));
  }
  const here = new Set(cards.map((c) => c.id));
  return { ...system, cards, lines, ...(system.flow && { flow: system.flow.filter((l) => here.has(l.from) && here.has(l.to)) }), legend: system.legend.filter((r) => !r.line || lines.some((l) => is_of(l, r.line))) };
}
