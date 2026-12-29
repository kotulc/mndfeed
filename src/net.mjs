/** **Reading other people's sites without being used against our own network.** Every address is
 *  checked as the connection is made, not before, so a name cannot change where it points in between;
 *  each redirect is checked again; size and time are limited. */
import { lookup } from "node:dns";
import { request as http } from "node:http";
import { request as https } from "node:https";
import { BlockList, isIP } from "node:net";

const TIMEOUT = 15_000;
const REDIRECTS = 3;

/** Addresses that are not the public internet. */
const inner = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24],
  ["224.0.0.0", 4], ["240.0.0.0", 4]]) inner.addSubnet(net, bits, "ipv4");
/** Never read, even where the owner allows an inner address: the clouds' own machine credentials. */
const never = new BlockList();
never.addSubnet("169.254.0.0", 16, "ipv4");
never.addSubnet("fe80::", 10, "ipv6");
never.addAddress("fd00:ec2::254", "ipv6");
/** Public IPv6 is 2000::/3, less the ranges that wrap an IPv4 address or are for examples. */
const outer6 = new BlockList();
outer6.addSubnet("2000::", 3, "ipv6");
const wrap6 = new BlockList();
for (const [net, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]]) wrap6.addSubnet(net, bits, "ipv6");

export function is_public(ip) {
  if (isIP(ip) === 4) return !inner.check(ip, "ipv4");
  return isIP(ip) === 6 && outer6.check(ip, "ipv6") && !wrap6.check(ip, "ipv6");
}
const allowed = (ip, inside) => inside ? !never.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4") : is_public(ip);

/** Whether an address the owner typed is plainly one of their own network's. */
export function is_inside(address) {
  const host = new URL(address).hostname.replace(/^\[|\]$/g, "");
  return isIP(host) ? !is_public(host) : !host.includes(".") || /\.(local|internal|lan|home|localhost|home\.arpa)$/.test(host);
}

const refuse = (host) => new Error(`${host} is not a public address`);

function once(url, { inside, limit, signal }) {
  return new Promise((done, fail) => {
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (isIP(host) && !allowed(host, inside)) return fail(refuse(host));
    const checked = (name, options, back) => lookup(name, { ...options, all: true }, (error, found) => {
      if (error) return back(new Error(`${name} could not be found`));
      if (!found.length || found.some((a) => !allowed(a.address, inside))) return back(refuse(name));
      return options.all ? back(null, found) : back(null, found[0].address, found[0].family);
    });
    const asked = (url.protocol === "https:" ? https : http)(url, { lookup: checked, signal, agent: false,
      headers: { "user-agent": "mndfeed", accept: "application/json, text/html;q=0.9, */*;q=0.5", "accept-encoding": "identity" } }, (reply) => {
      const parts = [];
      let size = 0;
      reply.on("data", (part) => {
        size += part.length;
        if (size > limit) reply.destroy(new Error(`${url.href} is larger than ${Math.round(limit / 1048576)} MB`));
        else parts.push(part);
      });
      reply.on("end", () => done({ status: reply.statusCode, headers: reply.headers, text: Buffer.concat(parts).toString("utf8") }));
      reply.on("error", fail);
    });
    asked.on("error", fail);
    asked.end();
  });
}

/** A page's text and where it was found after redirects; null when the site says it has none. `inside`
 *  lets the first address be on the owner's own network; a redirect to another host is always public. */
export async function get(address, { inside = false, limit = 12 * 1048576 } = {}) {
  const signal = AbortSignal.timeout(TIMEOUT);
  let url = new URL(address);
  const first = url.host;
  for (let turn = 0; turn <= REDIRECTS; turn++) {
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error(`${url.href} is not a plain web address`);
    let reply;
    try { reply = await once(url, { inside: inside && url.host === first, limit, signal }); }
    catch (error) { throw signal.aborted ? new Error(`${url.host} took too long to answer`) : error; }
    const { status, headers, text } = reply;
    if ([301, 302, 303, 307, 308].includes(status) && headers.location) { url = new URL(headers.location, url); continue; }
    if (status === 404 || status === 410) return null;
    if (status !== 200) throw new Error(`${url.host} answered with an error (${status})`);
    return { text, url: url.href, type: String(headers["content-type"] ?? "") };
  }
  throw new Error(`${address} redirects too many times`);
}
