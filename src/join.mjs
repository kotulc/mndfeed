/** **Sites that ask to join**, over those the hub lists. A site asks by pinging; it is let in only if it names the network itself, which
 *  only its owner can make it do, and it leaves by taking that away. */
import { is_web, name_of, networks_of, Refused, site_address, web_source } from "mndhub";

const MINUTE = 60_000;
/** The least time between two readings a site asks for, how long one may be unreachable, and how many may wait. */
const LEAST = MINUTE;
const GONE = 30 * 1440 * MINUTE;
const WAITING = 200;

/** Whether a site is still the network's: one that joined has to name it, each time it is read. */
export const stays = (config) => async (site, source) => site.source !== "joined" || (await networks_of(source)).includes(config().url);

export function joining(store, index, config, { fetcher, log = () => {} } = {}) {
  return {
    /** The owner adds a site from the admin page. */
    add(text) {
      const address = site_address(text);
      const had = store.site(address);
      if (had) { store.set(had.id, { state: "approved", ...(had.source === "joined" && { source: "admin" }) }); return store.site(address); }
      return store.add({ name: store.free_name(name_of(address)), address, source: "admin", state: "approved" });
    },

    /** A site's own ping: read again when it is in, else asked in by the network's rule. */
    async ping(text) {
      if (typeof text !== "string" || !is_web(text) || text.length > 500) throw new Refused('Send the site\'s address, as {"url": "https://example.org/"}');
      let address;
      try { address = site_address(text); } catch (error) { throw new Refused(error.message); }
      const { url, join, trust } = config();
      const known = store.site(address) ?? store.sites().find((s) => s.live === address);
      if (known?.state === "blocked") throw new Refused("This network does not take this site", 403);
      if (known?.state === "pending") return { state: "pending", message: "The network's owner has still to approve this site" };
      if (known) {
        if (!known.tried || Date.now() - known.tried > LEAST) void index.refresh(known);
        return { state: "approved", message: "The site will be read again now" };
      }
      if (join === "closed") throw new Refused("This network is not taking new sites", 403);
      if (store.sites("pending").length >= WAITING) throw new Refused("Too many sites are waiting for approval. Try again later", 429);
      const named = await networks_of(web_source(address, false, fetcher)).catch((error) => { throw new Refused(`The site could not be read: ${error.message}`); });
      if (!named.includes(url)) throw new Refused(`The site does not name this network yet. Add "network: ${url}" to its mndsite.yaml and publish it, or put <link rel="mnd-network" href="${url}"> on its first page`, 403);
      const open = join === "open" || trust.some((t) => address.startsWith(t));
      if (!store.site(address)) {
        const site = store.add({ name: store.free_name(name_of(address)), address, source: "joined", state: open ? "approved" : "pending" });
        log(`${address} asked to join${open ? " and is in" : ": waiting for approval"}`);
        if (open) void index.refresh(site);
      }
      return open ? { state: "approved", message: "Welcome. The site is being read now" } : { state: "pending", message: "The site is waiting for the network's owner to approve it" };
    },

    /** Those that joined and have not been reached for long are let go. */
    tidy() { for (const s of store.sites()) if (s.source === "joined" && s.failing && Date.now() - s.failing > GONE) store.remove(s.id); },
  };
}
