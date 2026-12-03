// AC29 — every ingested batch leaves a gather run row (Q8).
//
// Without it the status tool's `gather` field was always empty: brain run
// posted batches, and nothing anywhere said a gather had happened. The row
// carries counts only — what was gathered stays in brain_private.
//
// It fails until brain-ingest records gather runs.

import { assertEquals } from "../_shared/testing.ts";
import { type Deps, type GatherRun, handler } from "./index.ts";
import { INGEST_TOKEN_HEADER, type IngestBatch } from "../_shared/types.ts";

const TOKEN = "test-ingest-token-not-a-real-one";

function batch(n: number, overrides: Partial<IngestBatch> = {}): IngestBatch {
  return {
    batch_id: "11111111-2222-3333-4444-555555555555",
    gathered_at: "2026-12-03T20:42:00Z",
    items: Array.from({ length: n }, (_, i) => ({
      source: "clickup.tasks",
      source_id: `t-${i}`,
      kind: "task",
      title: `SECRET-TITLE ${i}`,
      body: `SECRET-BODY ${i}`,
      // The last of three goes to review: no project set.
      project: i === 2 ? null : "MyTT",
      body_sha256: String(i).repeat(64).slice(0, 64),
      screened: { patterns_version: "1.2.0", hits: [], withheld: false },
    })),
    watermarks: [{ source: "clickup.tasks", watermark: "2026-12-03T20:40:00Z" }],
    ...overrides,
  };
}

function post(body: unknown, token: string | null = TOKEN): Request {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (token !== null) headers.set(INGEST_TOKEN_HEADER, token);
  return new Request("https://example.supabase.co/brain-ingest", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function deps() {
  const runs: GatherRun[] = [];
  const d: Deps = {
    token: TOKEN,
    scopeRules: [{ source: "*", project: "MyTT", in_scope: true }],
    upsert: () => Promise.resolve({ inserted: true, changed: true }),
    sendToReview: () => Promise.resolve(),
    setWatermark: () => Promise.resolve(),
    readWatermarks: () => Promise.resolve([]),
    recordGather: (run) => {
      runs.push(run);
      return Promise.resolve();
    },
  };
  return { deps: d, runs };
}

Deno.test("ingest_records_gather_run: a stored batch writes one gather row with its counts", async () => {
  const { deps: d, runs } = deps();
  const response = await handler(post(batch(3)), d);

  assertEquals(response.status, 200);
  assertEquals(runs.length, 1);
  assertEquals(runs[0].status, "ok");
  assertEquals(runs[0].items_taken, 3, "items received");
  assertEquals(runs[0].items_done, 2, "items stored; the third went to review");
});

Deno.test("ingest_records_gather_run: the row carries no content", async () => {
  const { deps: d, runs } = deps();
  await handler(post(batch(3)), d);

  const text = JSON.stringify(runs[0]);
  for (const content of ["SECRET-TITLE", "SECRET-BODY", "clickup.tasks", "t-0"]) {
    assertEquals(text.includes(content), false, `${content} reached the run row`);
  }
  assertEquals(Object.keys(runs[0]).sort(), ["error", "items_done", "items_taken", "status"]);
});

Deno.test("ingest_records_gather_run: the function sends no times; the database stamps them", () => {
  // On mtb on 3 Dec the first gather row finished before it started: the start
  // came from the function's clock and the finish from the database's. Both
  // now come from the database (deps.ts), so the handler must not send one.
  const { deps: d, runs } = deps();
  return handler(post(batch(1)), d).then(() => {
    assertEquals("started_at" in runs[0], false);
    assertEquals("finished_at" in runs[0], false);
  });
});

Deno.test("ingest_records_gather_run: a watermark-only batch is still a gather", async () => {
  // A gather that found nothing new still happened, and AC18's second run is
  // exactly this case.
  const { deps: d, runs } = deps();
  await handler(post(batch(0)), d);

  assertEquals(runs.length, 1);
  assertEquals(runs[0].items_taken, 0);
  assertEquals(runs[0].status, "ok");
});

Deno.test("ingest_records_gather_run: an unauthorised or invalid request leaves no row", async () => {
  const { deps: d, runs } = deps();
  await handler(post(batch(1), null), d);
  await handler(post(batch(1), "wrong-token"), d);
  await handler(post("not json"), d);
  await handler(post({ batch_id: "nope" }), d);

  assertEquals(runs.length, 0, "a probe of the public endpoint must not write anything");
});

Deno.test("ingest_records_gather_run: a reading of the watermarks is not a gather", async () => {
  const { deps: d, runs } = deps();
  const headers = new Headers({ [INGEST_TOKEN_HEADER]: TOKEN });
  await handler(new Request("https://example.supabase.co/brain-ingest/watermarks", { headers }), d);

  assertEquals(runs.length, 0);
});
