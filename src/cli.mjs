/** **The commands**: start the index, change its list, and answer those who ask to join. They work on
 *  the same files a running index reads, so it follows within a minute. */
import { chownSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { add_entry, CONFIG, load_config, remove_entry, WORK } from "./config.mjs";
import { indexer } from "./indexer.mjs";
import { new_key, read_key, sessions } from "./keys.mjs";
import { serve } from "./server.mjs";
import { open_store } from "./store.mjs";

const say = (text) => console.log(text);
const log = (text) => console.log(`  ${new Date().toISOString().slice(11, 19)}  ${text}`);

export const COMMANDS = {
  start: ["", "Start the index and open it to your browser"],
  add: ["<address or folder>", "Add a site to your list"],
  remove: ["<name>", "Take a site out"],
  list: ["", "Show every site, and who is waiting to join"],
  approve: ["<name>", "Let a waiting site in"],
  block: ["<name>", "Turn a site away for good"],
  key: ["[admin|reader] [--new]", "Show the key for the admin page, or for reading a private network"],
};

const STARTER = `# Your network. Every setting: https://github.com/kotulc/mndfeed/blob/main/docs/settings.md
title: My network

# The sites in it: an address, or a folder on this machine
projects: []

# Who else may join: approve (you say yes to each), open (anyone who names this index), or closed
join: approve
`;

/** In a container started as root, the data folder is handed to an ordinary user and root given up. */
function drop_root(data) {
  const to = Number(process.env.MND_RUN_AS);
  if (!to || process.getuid?.() !== 0) return;
  mkdirSync(data, { recursive: true });
  const hand = (at) => { chownSync(at, to, to); if (statSync(at).isDirectory()) for (const name of readdirSync(at)) hand(join(at, name)); };
  hand(data);
  process.setgroups([]);
  process.setgid(to);
  process.setuid(to);
}

/** The index running over a folder's `mnd.yaml`; resolves once it answers. */
export async function start(dir = ".", { port, quiet = false } = {}) {
  const env = { ...process.env, ...(port && { PORT: String(port) }) };
  let config = load_config(dir, env);
  drop_root(config.data);
  mkdirSync(config.data, { recursive: true });
  const ignore = join(config.data, ".gitignore");
  if (config.data === join(config.dir, WORK) && !existsSync(ignore)) writeFileSync(ignore, "*\n");
  const made = !process.env.MND_ADMIN_KEY && !existsSync(join(config.data, "admin.key"));
  const keys = { admin: read_key(config.data, "admin"), reader: read_key(config.data, "reader") };
  const store = open_store(join(config.data, "index.db"));
  const tell = quiet ? () => {} : log;
  const index = indexer(store, config, { log: tell });
  const warn = () => {
    for (const s of config.sites) {
      if (s.missing) tell(`${s.name} is left out: there is no folder ${s.missing}. Give it a "live:" address to use where the folder is not`);
      else if (s.folder && !s.dir) tell(`${s.name} is left out: ${s.folder} has no built site`);
    }
  };
  index.sync(config);
  const server = serve({ store, index, config: () => config, sessions: sessions(keys), log: tell });
  await new Promise((done, fail) => server.once("error", (error) => fail(error.code === "EADDRINUSE" ? new Error(`Port ${config.port} is in use. Stop what uses it, or start with --port and another number`) : error))
    .listen(config.port, config.host, done));

  const stamp = () => existsSync(config.file) ? statSync(config.file).mtimeMs : 0;
  let seen = stamp();
  /** The list read again, and everything on this machine with it. */
  const reload = async () => {
    try { const next = load_config(dir, env); if (next.url !== config.url || next.port !== config.port) tell("The address or port changed: start again to use it"); config = { ...next, url: config.url, port: config.port, data: config.data }; }
    catch (error) { return tell(error.message); }
    index.sync(config);
    warn();
    await index.refresh_all((s) => !s.read || config.sites.some((c) => c.name === s.name && c.dir));
  };
  const turn = setInterval(() => {
    if (stamp() !== seen) { seen = stamp(); void reload(); } else void index.refresh_due();
    store.tidy();
  }, 60_000);

  if (!quiet) {
    say(`\n  ${config.title}\n\n  Open    ${config.url}\n  Manage  ${config.url}-/admin`);
    if (made) say(`  Key     ${keys.admin}\n\n  The key signs you in to Manage. It is kept in ${join(config.data, "admin.key")}`);
    if (config.access === "private") say("  This network is private: readers need its reader key (mndfeed key reader)");
    say("  Stop with Ctrl-C\n");
  }
  warn();
  // Sites in folders here may have been built since; the rest only when due
  const ready = index.refresh_all((s) => !s.tried || Date.now() - s.tried > 3600e3 || config.sites.some((c) => c.name === s.name && c.dir));
  const stop = () => { clearInterval(turn); server.close(); server.closeAllConnections(); store.close(); };
  return { config: () => config, server, store, index, ready, reload, keys, stop };
}

function table(rows) {
  const wide = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i]).length)));
  for (const r of rows) say(`  ${r.map((c, i) => String(c).padEnd(wide[i])).join("  ").trimEnd()}`);
}

export function help(name, commands = COMMANDS) {
  say(`\n  ${name}: one search and one home for all your sites\n`);
  table(Object.entries(commands).map(([c, [args, does]]) => [`${name} ${c} ${args}`.trimEnd(), does]));
  say("\n  They use the mnd.yaml in this folder. --dir names another\n");
}

/** Run one command; whether it was one of these. */
export async function run(name, [command, ...rest]) {
  const { values, positionals: [first] } = parseArgs({ args: rest, allowPositionals: true, options: {
    dir: { type: "string", default: "." }, port: { type: "string" }, new: { type: "boolean" }, list: { type: "string", default: "projects" } } });
  const dir = resolve(values.dir);
  const need = (what) => { if (!first) throw new Error(`Say ${what}: ${name} ${command} ${COMMANDS[command][0]}`); return first; };
  const with_store = (work) => {
    const config = load_config(dir);
    const store = open_store(join(config.data, "index.db"));
    try { return work(store, config); } finally { store.close(); }
  };
  const site = (store) => { const s = store.site(need("which site")); if (!s) throw new Error(`There is no site called "${first}". See them with: ${name} list`); return s; };

  if (command === "start") {
    if (!existsSync(join(dir, CONFIG))) { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, CONFIG), STARTER); say(`  Wrote ${CONFIG}, the list of your sites`); }
    const running = await start(dir, { port: values.port });
    for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { running.stop(); process.exit(0); });
  } else if (command === "add") {
    const added = add_entry(dir, need("what to add"), values.list);
    say(`  Added ${added.name}. A running index reads it within a minute`);
  } else if (command === "remove") {
    if (!remove_entry(dir, need("which site"))) with_store((store) => store.remove(site(store).id));
    say(`  Removed ${first}`);
  } else if (command === "list") {
    with_store((store, config) => {
      const counts = store.counts();
      const held = store.sites();
      const rows = [...held.map((s) => [s.name, s.state === "pending" ? "waiting to join" : s.state === "blocked" ? "blocked" : s.error ? "cannot be read" : s.read ? `${counts.get(s.id).pages} pages` : "not read yet", s.address, s.error ?? ""]),
        ...config.sites.filter((c) => !held.some((s) => s.name === c.name)).map((c) => [c.name, "not read yet", c.address ?? c.missing, ""])];
      if (rows.length) table(rows); else say(`  No sites yet. Add one with: ${name} add https://example.org/`);
    });
  } else if (command === "approve") {
    with_store((store) => store.set(site(store).id, { state: "approved", tried: null }));
    say(`  ${first} is in. A running index reads it within a minute`);
  } else if (command === "block") {
    with_store((store) => { const s = site(store); if (s.source === "config") throw new Error(`${first} is in ${CONFIG}. Take it out with: ${name} remove ${first}`); store.set(s.id, { state: "blocked" }); });
    say(`  ${first} is blocked`);
  } else if (command === "key") {
    const role = first ?? "admin";
    if (!["admin", "reader"].includes(role)) throw new Error("There are two keys: admin and reader");
    const { data } = load_config(dir);
    say(`  ${values.new ? new_key(data, role) : read_key(data, role)}`);
    if (values.new) say("  Start the index again to use it. Everyone signed in with the old one is signed out");
  } else return false;
  return true;
}

export async function main(args, name) {
  try { if (!args.length || !(await run(name, args))) { help(name); if (args.length && !/^(-h|--help|help)$/.test(args[0])) process.exitCode = 1; } }
  catch (error) { console.error(`  ${error.message}`); process.exitCode = 1; }
}
