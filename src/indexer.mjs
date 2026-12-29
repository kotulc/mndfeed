/** **Which sites are in the index, and keeping them read.** The owner's list is always in. Anyone else
 *  asks by pinging; a site is let in only if it names this index itself, which only its owner can
 *  make it do, and it leaves by taking that away. */
import { is_web, name_of, site_address } from "./config.mjs";
import { is_inside } from "./net.mjs";
import { folder_source, networks_of, read_site, web_source } from "./read.mjs";

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
/** How old a reading may get, the least time between two, how long a site may be unreachable, and how many may wait. */
const STALE = 60 * MINUTE;
const LEAST = MINUTE;
const GONE = 30 * DAY;
const WAITING = 200;
const AT_ONCE = 4;

/** What went wrong in asking, to be said to whoever asked. */
export class Refused extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export function indexer(store, config, { fetcher, log = () => {} } = {}) {
  let listed = new Map();
  const busy = new Map();

  const source_of = (site) => {
    const held = listed.get(site.name);
    if (held?.dir) return folder_source(site.address, held.dir);
    // Only an address the owner typed may be on their own network
    return web_source(site.address, site.source !== "joined" && is_inside(site.address), fetcher);
  };

  async function read(site) {
    const now = Date.now();
    try {
      const source = source_of(site);
      if (site.source === "joined" && !(await networks_of(source)).includes(config.url)) {
        store.remove(site.id);
        log(`${site.name} left: it no longer names this index`);
        return { state: "left" };
      }
      const held = listed.get(site.name);
      const got = await read_site(source);
      const moved = store.save(site, { ...got, title: held?.title ?? got.title, description: held?.description ?? got.description });
      log(`read ${site.name}: ${got.pages.length} pages${site.read ? `, ${moved.added} new, ${moved.changed} changed` : ""}`);
      return { state: "read" };
    } catch (error) {
      const failing = site.failing ?? now;
      log(`could not read ${site.name}: ${error.message}`);
      if (site.source === "joined" && now - failing > GONE) store.remove(site.id);
      else store.set(site.id, { tried: now, failing, error: String(error.message).slice(0, 300) });
      return { state: "failed", error: error.message };
    }
  }

  /** A site read now, or the reading under way. */
  const refresh = (site) => {
    if (!busy.has(site.id)) busy.set(site.id, read(site).finally(() => busy.delete(site.id)));
    return busy.get(site.id);
  };

  async function refresh_all(due = () => true) {
    const queue = store.sites("approved").filter(due);
    await Promise.all(Array.from({ length: AT_ONCE }, async () => { while (queue.length) await refresh(queue.shift()); }));
  }

  return {
    refresh, refresh_all,
    refresh_due: () => refresh_all((s) => !s.tried || Date.now() - s.tried > STALE),

    /** The store's sites made to match the owner's list. */
    sync(next) {
      config = next;
      listed = new Map(config.sites.filter((s) => s.address && (s.dir || !s.folder)).map((s) => [s.name, s]));
      for (const site of store.sites()) {
        const held = listed.get(site.name);
        if (site.source === "config" && held?.address !== site.address) store.remove(site.id);
      }
      for (const s of listed.values()) {
        // A site that joined or was added by hand, and is now listed, is the list's
        for (const other of [store.site(s.address), store.site(s.name)]) if (other && other.source !== "config") store.remove(other.id);
        const site = store.site(s.name) ?? store.add({ name: s.name, address: s.address, source: "config", state: "approved", kind: s.kind, live: s.live });
        store.set(site.id, { kind: s.kind, live: s.live ?? "" });
      }
    },

    /** The owner adds a site from the admin page. */
    add(text) {
      const address = site_address(text);
      const had = store.site(address);
      if (had) { store.set(had.id, { state: "approved", ...(had.source === "joined" && { source: "admin" }) }); return store.site(address); }
      return store.add({ name: store.free_name(name_of(address)), address, source: "admin", state: "approved" });
    },

    /** A site's own ping: read again when it is in, else asked in by the index's rule. */
    async ping(text) {
      if (typeof text !== "string" || !is_web(text) || text.length > 500) throw new Refused('Send the site\'s address, as {"url": "https://example.org/"}');
      let address;
      try { address = site_address(text); } catch (error) { throw new Refused(error.message); }
      const known = store.site(address) ?? store.sites().find((s) => s.live === address);
      if (known?.state === "blocked") throw new Refused("This index does not take this site", 403);
      if (known?.state === "pending") return { state: "pending", message: "The index's owner has still to approve this site" };
      if (known) {
        if (!known.tried || Date.now() - known.tried > LEAST) void refresh(known);
        return { state: "approved", message: "The site will be read again now" };
      }
      if (config.join === "closed") throw new Refused("This index is not taking new sites", 403);
      if (store.sites("pending").length >= WAITING) throw new Refused("Too many sites are waiting for approval. Try again later", 429);
      const named = await networks_of(web_source(address, false, fetcher)).catch((error) => { throw new Refused(`The site could not be read: ${error.message}`); });
      if (!named.includes(config.url)) throw new Refused(`The site does not name this index yet. Add "network: ${config.url}" to its mndsite.yaml and publish it, or put <link rel="mnd-network" href="${config.url}"> on its first page`, 403);
      const open = config.join === "open" || config.trust.some((t) => address.startsWith(t));
      if (!store.site(address)) {
        const site = store.add({ name: store.free_name(name_of(address)), address, source: "joined", state: open ? "approved" : "pending" });
        log(`${address} asked to join${open ? " and is in" : ": waiting for approval"}`);
        if (open) void refresh(site);
      }
      return open ? { state: "approved", message: "Welcome. The site is being read now" } : { state: "pending", message: "The site is waiting for the index's owner to approve it" };
    },
  };
}
