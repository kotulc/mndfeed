/** The little of HTML an index needs: a page's title, its line, its links and its words. One pass over
 *  the text, so a page written to be slow to read is not. */

const VOID = new Set(["script", "style", "noscript", "template", "svg", "head"]);
const ASIDE = new Set(["nav", "header", "footer", "aside"]);
const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–", hellip: "…", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", middot: "·", copy: "©" };

export function plain(text) {
  return text.replace(/&(#x?[0-9a-f]{1,6}|[a-z]{2,8});/gi, (all, name) => {
    if (name[0] !== "#") return NAMED[name.toLowerCase()] ?? all;
    const code = name[1].toLowerCase() === "x" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code < 0xe000) ? String.fromCodePoint(code) : "";
  }).replace(/\s+/g, " ").trim();
}

function attributes(tag) {
  const out = {};
  for (const m of tag.slice(0, 4000).matchAll(/([a-z][a-z0-9:_-]{0,40})\s{0,9}=\s{0,9}(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) out[m[1].toLowerCase()] ??= plain(m[2] ?? m[3] ?? m[4] ?? "");
  return out;
}

export function read_html(html) {
  const out = { title: "", description: "", icon: "", links: [], text: "", network: undefined, hidden: false };
  const words = [];
  let heading = "";
  let at = 0;
  let skip = null;   // the element whose words are not the page's
  let depth = 0;
  let into = null;
  const lower = html.toLowerCase();
  while (at < html.length) {
    const open = html.indexOf("<", at);
    const said = html.slice(at, open < 0 ? undefined : open);
    if (into === "title") out.title += said;
    else if (into === "h1" && !skip) heading += said;
    if (!skip && said.trim()) words.push(said);
    if (open < 0) break;
    if (html.startsWith("<!--", open)) { const end = html.indexOf("-->", open + 4); at = end < 0 ? html.length : end + 3; continue; }
    const close = html.indexOf(">", open);
    if (close < 0) break;
    const tag = html.slice(open + 1, close);
    at = close + 1;
    const [, slash, raw] = /^(\/?)([a-z][a-z0-9]*)/i.exec(tag) ?? [];
    if (!raw) continue;
    const name = raw.toLowerCase();
    if (slash) {
      if (name === skip && --depth === 0) skip = null;
      if (name === into) into = null;
      if (!skip) words.push(" ");
      continue;
    }
    // Raw text, in which tags are not tags
    if (name === "script" || name === "style") { const end = lower.indexOf(`</${name}`, at); at = end < 0 ? html.length : end; if (end >= 0) at = html.indexOf(">", end) + 1 || html.length; continue; }
    if (name === "title" && !out.title && skip !== "svg") into = "title";
    if (name === "h1" && !heading) into = "h1";
    if (["meta", "link", "a"].includes(name)) {
      const a = attributes(tag);
      const called = (a.name ?? a.property ?? "").toLowerCase();
      if (name === "meta" && called === "description") out.description = a.content ?? "";
      if (name === "meta" && called === "og:description") out.description ||= a.content ?? "";
      if (name === "meta" && called === "robots" && /noindex/i.test(a.content ?? "")) out.hidden = true;
      if (name === "link" && a.rel === "mnd-network") out.network = a.href;
      if (name === "link" && /(^|\s)icon(\s|$)/i.test(a.rel ?? "")) out.icon ||= a.href ?? "";
      if (name === "a" && a.href && out.links.length < 500) out.links.push(a.href);
    }
    if (tag.endsWith("/")) continue;
    if (skip) { if (name === skip) depth++; }
    else if (VOID.has(name) || ASIDE.has(name)) { skip = name; depth = 1; }
    else words.push(" ");
  }
  return { ...out, title: plain(out.title) || plain(heading), heading: plain(heading), text: plain(words.join("")) };
}
