#!/usr/bin/env node
import "../src/quiet.mjs";

// Loaded once the above is in place: Node warns as it loads its own modules
const { main } = await import("../src/cli.mjs");

await main(process.argv.slice(2), "mndfeed");
