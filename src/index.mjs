/** What another tool (mndspace's `mnd`) uses of the index. */
export { load_config, add_entry, remove_entry, CONFIG, WORK } from "./config.mjs";
export { open_store } from "./store.mjs";
export { indexer } from "./indexer.mjs";
export { serve } from "./server.mjs";
export { start, run, COMMANDS } from "./cli.mjs";
export { parse as read_yaml } from "yaml";
