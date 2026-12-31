/** **An index without a server**: reads every site once and writes what it would answer as files, at the same addresses
 *  (docs/api.md, "As files"), for a host that only serves files, such as GitHub Pages. Run again, it finds what is new by the
 *  index it kept. What needs a server, joining by a ping and a private network, a file host cannot do. */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { answers_of, page_file } from "./answers.mjs";
import { indexer } from "./indexer.mjs";
import { open_store } from "./store.mjs";

/** The most of a page's words that are given to be searched. */
const TEXT = 12_000;
const NEWS = 100;

/** The network's answers written in `out`, where its home site is; `config` as `load_config` gives it with `published`. A site that
 *  cannot be read is kept as it was last read, and told in `failed`. */
export async function publish(config, out, { log = () => {}, fetcher } = {}) {
  if (config.access !== "public") throw new Error("A private network needs a server that asks for a key. Files are open to everyone");
  mkdirSync(config.data, { recursive: true });
  const store = open_store(join(config.data, "published.db"));
  try {
    const index = indexer(store, config, { log, fetcher });
    index.sync(config);
    await index.refresh_all();
    store.tidy();
    const failed = store.sites("approved").filter((s) => s.error).map(({ name, error, read }) => ({ name, error, held: !!read }));

    const { answers } = answers_of(store, () => ({ ...config, join: "closed" }), { files: true });
    const ask = (path, said = {}) => answers[path](new URLSearchParams(said));
    const texts = store.texts();
    const pages = ask("/api/pages");
    const files = {
      // Every page with its words: the reader's browser searches them
      "api/search": { ...pages, all: true, results: store.pages().map((p, i) => ({ ...pages.results[i], text: (texts.get(p.id) ?? "").slice(0, TEXT) })) },
      "api/pages": pages,
      ...Object.fromEntries(store.sites("approved").map(({ name }) => [`api/${page_file(name)}`, ask("/api/pages", { site: name })])),
      "api/activity": ask("/api/activity", { limit: NEWS }),
      ...Object.fromEntries(["network", "tags", "charts", "system", "model"].map((name) => [`api/${name}`, ask(`/api/${name}`)])),
      ...(!existsSync(join(out, "feed.json")) && { "feed.json": ask("/feed.json", { limit: NEWS }) }),
    };
    for (const [path, said] of Object.entries(files)) {
      mkdirSync(dirname(join(out, path)), { recursive: true });
      writeFileSync(join(out, path), JSON.stringify(said));
    }
    return { sites: store.sites("approved").length, pages: pages.results.length, files: Object.keys(files), failed };
  } finally { store.close(); }
}
