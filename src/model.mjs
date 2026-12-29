/** **The network as a model MndFlow opens**: each site a block, its folders and pages the blocks inside,
 *  and a line where one links to another. A link is drawn where its two ends part, so each layer shows
 *  how the things on it lean on each other. Read by `?network=` in MndFlow's app. */

const PAGES = 400;      // of one site
const LINES = 24;       // of one layer: the most linked
const FORWARD = { line: { dir: "forward" } };
const line = (text) => text.replace(/\s+/g, " ").trim();
const slash = (url) => url.replace(/\/*$/, "/");
const said = (part) => { try { return decodeURIComponent(part); } catch { return part; } };

export function model_of(config, sites, pages) {
  const root = "network";
  const blocks = {
    workspace: { id: "workspace", parent: null, name: config.title, description: line(config.description) || "Every site of this network, and how they link to each other" },
    [root]: { id: root, parent: "workspace", name: "Sites", type: "model", def: {}, order: 1, description: "Open a site to see its pages. A line is a link between them." },
  };
  const orders = new Map();
  const add = (id, parent, name, rest = {}) => {
    const order = (orders.get(parent) ?? 0) + 1;
    orders.set(parent, order);
    blocks[id] = { id, parent, name, order, ...rest };
  };
  const by_url = new Map();
  const roots = [];

  for (const s of sites) {
    const id = `${root}.${s.name}`;
    add(id, root, s.title || s.name, { ...(s.description && { description: line(s.description) }), values: [{ name: "address", value: s.address }] });
    for (const at of [s.address, s.live, s.repo]) if (at) roots.push([slash(at), id]);
    // The folders of a page's address are the blocks it sits in
    const held = new Map([["", id]]);
    const place = (parts) => {
      const key = parts.join("/");
      if (!held.has(key)) {
        const parent = place(parts.slice(0, -1));
        const own = `${id}.p${held.size}`;
        held.set(key, own);
        const name = said(parts.at(-1)).replace(/[-_]+/g, " ").trim() || "page";
        add(own, parent, name[0].toUpperCase() + name.slice(1));
      }
      return held.get(key);
    };
    for (const p of pages.filter((x) => x.site === s.id).slice(0, PAGES)) {
      const own = place(p.url.slice(s.address.length).replace(/[?#].*$/, "").split("/").filter(Boolean).slice(0, 6));
      by_url.set(slash(p.url), own);
      if (s.live) by_url.set(slash(s.live + p.url.slice(s.address.length)), own);
      if (own !== id) Object.assign(blocks[own], { name: p.title, ...(p.summary && { description: line(p.summary) }), values: [{ name: "address", value: p.url }] });
    }
  }
  // The longest address first, so a site under another's address is itself
  roots.sort((a, b) => b[0].length - a[0].length);

  const way = (id) => { const out = []; for (let at = id; at; at = blocks[at].parent) out.unshift(at); return out; };
  const layers = new Map();
  for (const p of pages) {
    const from = by_url.get(slash(p.url));
    if (!from) continue;
    for (const link of JSON.parse(p.links)) {
      const url = slash(link);
      const to = by_url.get(url) ?? roots.find(([at]) => url.startsWith(at))?.[1];
      if (!to || to === from) continue;
      const [a, b] = [way(from), way(to)];
      let part = 0;
      while (part < a.length && a[part] === b[part]) part++;
      // One inside the other: the nesting says it
      if (part >= a.length || part >= b.length) continue;
      const layer = layers.get(a[part - 1]) ?? layers.set(a[part - 1], new Map()).get(a[part - 1]);
      const pair = `${a[part]} ${b[part]}`;
      layer.set(pair, (layer.get(pair) ?? 0) + 1);
    }
  }
  const edges = {};
  for (const layer of layers.values()) {
    [...layer].sort((x, y) => y[1] - x[1]).slice(0, LINES).forEach(([pair, count], i) => {
      const [from, to] = pair.split(" ");
      const id = `${from}.to.${to.split(".").at(-1)}`;
      edges[id] = { id, from, to, order: i + 1, settings: FORWARD, ...(count > 1 && { name: `${count} links` }) };
    });
  }
  return { schema: "1.0", id: "workspace", graph: { root: "workspace", blocks, edges } };
}
