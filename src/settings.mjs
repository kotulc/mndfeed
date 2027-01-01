/** **How the server is set up**: the network in `mnd.yaml`, as MndHub reads it, and what is under its `feed`. A host's environment wins
 *  over the file, so the same folder runs here and deployed. */
import { resolve } from "node:path";
import { CONFIG, host_of, load_config, PORT, site_address } from "mndhub";

const KEYS = ["url", "port", "join", "trust", "access"];
const JOIN = ["approve", "open", "closed"];
const ACCESS = ["public", "private"];
const LOCAL = ["localhost", "127.0.0.1", "[::1]"];

const one_of = (key, value, allowed) => {
  if (allowed.includes(value)) return value;
  throw new Error(`${CONFIG}: "${key}" is ${JSON.stringify(value)}, and can be ${allowed.join(", ")}`);
};

/** Where the host says it serves us, by the platforms that say. */
const hosted_at = (env) => env.MND_URL || env.RENDER_EXTERNAL_URL
  || (env.RAILWAY_PUBLIC_DOMAIN && `https://${env.RAILWAY_PUBLIC_DOMAIN}`)
  || (env.FLY_APP_NAME && `https://${env.FLY_APP_NAME}.fly.dev`);

/** The network and the server's settings as one. `address` is the server's own; `url` is the hub's, which members name, and the server's own
 *  where the hub is published nowhere else. Then the sites built in folders here are served too. */
export function load_settings(dir = ".", env = process.env) {
  const { feed = {}, published_at, data } = load_config(dir);
  const odd = Object.keys(feed).find((k) => !KEYS.includes(k));
  if (odd) throw new Error(`${CONFIG}: there is no "${odd}" setting under "feed". It can hold ${KEYS.join(", ")}`);
  const port = Number(env.PORT || feed.port || PORT);
  const address = site_address(hosted_at(env) || feed.url || `http://localhost:${port}/`);
  if (new URL(address).pathname !== "/") throw new Error(`${CONFIG}: the server's "url" is an address with no folder after the host`);

  const config = load_config(dir, published_at ? { published: true } : { url: address });
  // The hub's own pages are read where they are published
  if (published_at) for (const s of config.sites) if (s.home) { delete s.folder; delete s.dir; }
  return {
    ...config, address, port,
    host: env.HOST || (LOCAL.includes(host_of(address, "hostname")) ? "127.0.0.1" : "0.0.0.0"),
    join: one_of("join", env.MND_JOIN || (feed.join ?? "closed"), JOIN),
    access: one_of("access", env.MND_ACCESS || (feed.access ?? "public"), ACCESS),
    trust: [feed.trust ?? []].flat().map(site_address),
    data: env.MND_DATA ? resolve(dir, env.MND_DATA) : data,
    proxied: env.MND_TRUST_PROXY === "1" || !!(env.RENDER || env.FLY_APP_NAME || env.RAILWAY_PUBLIC_DOMAIN),
  };
}
