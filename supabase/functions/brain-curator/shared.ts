// What deps.ts and model.ts need from the curator at run time.
//
// These lived in index.ts, but index.ts starts the server with a top-level
// `await import("./deps.ts")`. A value deps.ts (or model.ts) imports from
// index.ts makes that a cycle: deps.ts waits for index.ts to finish, and
// index.ts waits for deps.ts. Deployed, the worker never starts ("Top-level
// await promise never resolved"). So the values live here, and index.ts
// re-exports them. Only `import type` from index.ts is safe; the check in
// startup.test.ts holds that line.
//
// Slice 3 owns this file.

import { CURATOR_TOKEN_HEADER } from "../_shared/types.ts";
import { headerTokenMatches } from "../_shared/token.ts";

/** Whether this request may start a batch. Checked before anything else,
 *  including opening a database connection's worth of work. */
export function triggerAllowed(request: Request, expected: string): boolean {
  return headerTokenMatches(request, CURATOR_TOKEN_HEADER, expected);
}

/** The model refused the request outright: over the free limit, a bad token,
 *  a retired model. Every later call in the batch would be refused too, so
 *  the batch stops rather than counting a failure against each item. */
export class ModelRefused extends Error {
  override name = "ModelRefused";
}
