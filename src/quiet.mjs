/** Node's SQLite is called experimental each time it is loaded, over what we have to say. Import this before what uses it is loaded. */
const warn = process.emitWarning;
process.emitWarning = (said, ...more) => { if (!/SQLite is an experimental/.test(said?.message ?? said)) warn.call(process, said, ...more); };
