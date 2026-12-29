/** **Who may manage the index, and who may read a private one.** A key for each, from the environment
 *  or made on first use in a file only its owner can read. A sign-in is a signed cookie, not a record. */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DAYS = 30;
const digest = (text) => createHash("sha256").update(text).digest();
const same = (a, b) => timingSafeEqual(digest(a), digest(b));

export function read_key(data, role, env = process.env) {
  const said = env[`MND_${role.toUpperCase()}_KEY`]?.trim();
  if (said) {
    if (said.length < 16) throw new Error(`MND_${role.toUpperCase()}_KEY is too short to be safe. Use at least 16 characters`);
    return said;
  }
  const file = join(data, `${role}.key`);
  return existsSync(file) ? readFileSync(file, "utf8").trim() : new_key(data, role);
}

export function new_key(data, role) {
  mkdirSync(data, { recursive: true });
  const key = randomBytes(24).toString("base64url");
  writeFileSync(join(data, `${role}.key`), `${key}\n`, { mode: 0o600 });
  return key;
}

/** Sign-ins against the two keys. Changing a key ends every sign-in made with it. */
export function sessions(keys) {
  const sign = (role, until) => createHmac("sha256", digest(`session:${keys[role]}`)).update(`${role}.${until}`).digest("base64url");
  return {
    seconds: DAYS * 86400,
    /** The role a key gives, or undefined. */
    role: (key) => typeof key === "string" && key.length <= 200 ? ["admin", "reader"].find((r) => same(key.trim(), keys[r])) : undefined,
    make(role) {
      const until = Date.now() + DAYS * 86400e3;
      return `${role}.${until}.${sign(role, until)}`;
    },
    read(cookie) {
      const [role, until, mark] = String(cookie ?? "").split(".");
      if (!["admin", "reader"].includes(role) || !mark || !(Number(until) > Date.now())) return undefined;
      return same(mark, sign(role, until)) ? role : undefined;
    },
  };
}
