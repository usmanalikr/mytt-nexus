// Every function starts its server from index.ts with a top-level
// `await import("./deps.ts")`. If deps.ts, or anything it loads, imports a
// value from index.ts, the two wait on each other and the deployed worker never
// starts: "Top-level await promise never resolved". The unit tests call the
// handlers directly, so they never take that path and cannot see it. This check
// does: from any file other than index.ts and the tests, an import from
// ./index.ts must be `import type`.
//
// Found on the first deploy to mtb (3 Dec): brain-curator's deps.ts took
// triggerAllowed, and model.ts ModelRefused, from index.ts.

import { assertEquals } from "../_shared/testing.ts";

const FUNCTIONS = ["brain-ingest", "brain-curator", "brain-mcp"];
const VALUE_IMPORT_FROM_INDEX = /^import\s+(?!type\b)[^;]*?from\s+["']\.\/index\.ts["']/gms;

Deno.test("no file a function loads at startup imports a value from its index.ts", async () => {
  const offenders: string[] = [];
  for (const fn of FUNCTIONS) {
    const dir = new URL(`../${fn}/`, import.meta.url);
    for await (const entry of Deno.readDir(dir)) {
      const name = entry.name;
      if (!entry.isFile || !name.endsWith(".ts")) continue;
      if (name === "index.ts" || name.endsWith(".test.ts")) continue;
      const text = await Deno.readTextFile(new URL(name, dir));
      for (const match of text.matchAll(VALUE_IMPORT_FROM_INDEX)) {
        offenders.push(`${fn}/${name}: ${match[0].replace(/\s+/g, " ")}`);
      }
    }
  }
  assertEquals(offenders, []);
});
