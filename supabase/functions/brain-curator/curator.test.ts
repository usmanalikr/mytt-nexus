// AC9-AC12, AC16, AC19, AC20 and AC22 — the curator.
//
// This is the only place in the brain where a model decides anything, and the
// only place where a mistake is published rather than merely logged. Every test
// here is about a guard that stands between the model and the team layer.
//
// Slice T owns this file. It fails until slice 3 exists.

import { assertEquals, assertRejects } from "../_shared/testing.ts";
import { ModelRefused, runBatch, triggerAllowed, type CuratorDeps, type QueuedItem } from "./index.ts";
import { CURATOR_DEFAULTS, CURATOR_TOKEN_HEADER, type Curation } from "../_shared/types.ts";

function queued(n: number): QueuedItem[] {
  return Array.from({ length: n }, (_, i) => ({
    msg_id: i + 1,
    private_item_id: `i${i + 1}`,
    source: "em_tracker.meetings",
    kind: "meeting",
    title: `Meeting ${i + 1}`,
    body: `The release moved to 5 Dec. Item ${i + 1}.`,
  }));
}

function published(id: string, tier: 1 | 2 | 3 = 3): Curation {
  return {
    source_item_id: id,
    outcome: "published",
    reason: "the release date moved",
    items: [{
      tier,
      kind: "date",
      title: "Release moved to 5 Dec",
      body: "The release has moved to 5 Dec.",
      status: "n/a",
      left_out: [],
    }],
  };
}

/** Records everything the curator did, so a test can assert on the whole
 *  transaction rather than on one write at a time. */
function deps(overrides: Partial<CuratorDeps> = {}) {
  const written = { items: [] as unknown[], outcomes: [] as Curation[], flags: [] as unknown[] };
  const requeued: number[] = [];
  const retried: QueuedItem[] = [];
  const extras: { attempt: number; screenHits: { pattern_id: string }[] }[] = [];
  const runs: Record<string, unknown>[] = [];
  const calls: { prompt: string; body: string }[] = [];
  const base: CuratorDeps = {
    settings: { ...CURATOR_DEFAULTS, publishEnabled: true },
    now: () => 0,
    deadline: 120_000,
    take: (n) => Promise.resolve(queued(n)),
    callModel: ({ prompt, body }) => {
      calls.push({ prompt, body });
      const id = body.match(/Item (\d+)/)?.[1] ?? "1";
      return Promise.resolve({
        json: published(`i${id}`),
        tokensIn: 2500,
        tokensOut: 500,
      });
    },
    record: (curation, items, _msgId, extra) => {
      extras.push(extra);
      written.outcomes.push(curation);
      written.items.push(...items);
      if (curation.outcome === "flagged") written.flags.push(curation);
      return Promise.resolve();
    },
    requeue: (msgId) => {
      requeued.push(msgId);
      return Promise.resolve();
    },
    retryLater: (item) => {
      retried.push(item);
      return Promise.resolve();
    },
    openRun: (row) => {
      runs.push({ ...row, status: "running" });
      return Promise.resolve("run-1");
    },
    closeRun: (id, row) => {
      runs.push({ id, ...row });
      return Promise.resolve();
    },
    neuronsSpentToday: () => Promise.resolve(0),
    writeDigest: () => Promise.resolve(),
  };
  return { deps: { ...base, ...overrides }, written, requeued, retried, extras, runs, calls };
}

Deno.test("test_record_all_or_nothing", async () => {
  // AC9 — a curation covering N items produces N outcomes, and invalid JSON or
  // a missing item writes nothing at all. A half-written batch would leave an
  // item that looks curated but has no team item and no flag: invisible.
  const d = deps({
    take: () => Promise.resolve(queued(3)),
    record: () => Promise.reject(new Error("constraint violation on the third")),
  });

  await assertRejects(() => runBatch(d.deps));

  assertEquals(d.written.items.length, 0, "nothing is written when the transaction fails");
  assertEquals(d.written.outcomes.length, 0);
});

Deno.test("test_flagged_never_published_without_decision", async () => {
  // AC10 — a flag writes a flags row and no brain.items row. Nothing flagged
  // reaches the team without Usman's decision in `brain review`.
  const d = deps({
    take: () => Promise.resolve(queued(1)),
    callModel: () =>
      Promise.resolve({
        json: {
          source_item_id: "i1",
          outcome: "flagged",
          reason: "the date moved for a commercial reason",
          flag_reason: "the new date can be published, the reason cannot",
          items: [],
        } as Curation,
        tokensIn: 2500,
        tokensOut: 300,
      }),
  });

  await runBatch(d.deps);

  assertEquals(d.written.flags.length, 1);
  assertEquals(d.written.items.length, 0, "a flagged item never reaches brain.items");
});

Deno.test("test_decisions_default_to_proposed", async () => {
  // AC11 — without evidence of agreement a decision is stored as proposed.
  // Otherwise every passing remark in a meeting would read as policy.
  const d = deps({
    take: () => Promise.resolve([{
      msg_id: 1,
      private_item_id: "i1",
      source: "em_tracker.meetings",
      kind: "meeting",
      title: "Roadmap meeting",
      body: "I think we'll go with Postgres full-text search for now.",
    }]),
    callModel: () =>
      Promise.resolve({
        json: {
          source_item_id: "i1",
          outcome: "published",
          reason: "a search approach was discussed",
          items: [{
            tier: 3,
            kind: "decision",
            title: "Search approach",
            body: "Postgres full-text search is the current direction.",
            status: "proposed",
            left_out: [],
          }],
        } as Curation,
        tokensIn: 2500,
        tokensOut: 400,
      }),
  });

  await runBatch(d.deps);

  const item = d.written.items[0] as { status: string };
  assertEquals(item.status, "proposed");
});

Deno.test("test_curator_validates_and_retries", async () => {
  // AC12 — output that fails the schema is retried once, then flagged. There
  // is no JSON mode on this model (D5), so this is the only thing standing
  // between a chatty answer and the team layer.
  let attempt = 0;
  const d = deps({
    take: () => Promise.resolve(queued(1)),
    callModel: () => {
      attempt += 1;
      if (attempt === 1) {
        return Promise.resolve({
          json: { outcome: "published" } as unknown as Curation, // no source_item_id, no items
          tokensIn: 2500,
          tokensOut: 120,
        });
      }
      return Promise.resolve({ json: published("i1"), tokensIn: 2500, tokensOut: 500 });
    },
  });

  await runBatch(d.deps);

  assertEquals(attempt, 2, "one retry, not none and not a loop");
  assertEquals(d.written.outcomes[0].outcome, "published");
});

Deno.test("test_curator_validates_and_retries: an answer without an id is still valid", async () => {
  // Found by the first comparison check on 4 Dec: Gemma leaves source_item_id
  // out, the validator rejected every answer for it, and after the retry each
  // item became an "invalid answer" flag. The id is overwritten with the
  // queue's own a few lines later anyway, so it must not decide validity —
  // it cost every item a retry and hid every real judgement.
  let calls = 0;
  const { source_item_id: _dropped, ...answerWithoutId } = published("i1");
  const d = deps({
    take: () => Promise.resolve(queued(1)),
    callModel: () => {
      calls += 1;
      return Promise.resolve({ json: answerWithoutId as unknown as Curation, tokensIn: 2500, tokensOut: 500 });
    },
  });

  await runBatch(d.deps);

  assertEquals(calls, 1, "no retry for a missing id");
  assertEquals(d.written.outcomes[0].outcome, "published", "the model's judgement is kept");
  assertEquals(d.written.outcomes[0].source_item_id, "i1", "with the queue's id");
});

Deno.test("test_curator_validates_and_retries: the model's id never wins", async () => {
  // The other half of the same rule: an id the model invents is replaced by
  // the queue's before anything is recorded.
  const d = deps({
    take: () => Promise.resolve(queued(1)),
    callModel: () => Promise.resolve({ json: published("someone-elses-item"), tokensIn: 2500, tokensOut: 500 }),
  });

  await runBatch(d.deps);

  assertEquals(d.written.outcomes[0].source_item_id, "i1");
});

Deno.test("test_curator_flags_after_the_retry_fails", async () => {
  // AC12 — the second failure flags rather than dropping the item or guessing.
  const d = deps({
    take: () => Promise.resolve(queued(1)),
    callModel: () =>
      Promise.resolve({ json: { outcome: "maybe" } as unknown as Curation, tokensIn: 2500, tokensOut: 90 }),
  });

  await runBatch(d.deps);

  assertEquals(d.written.flags.length, 1);
  assertEquals(d.written.items.length, 0);
});

Deno.test("test_curator_prompt_starts_with_the_policy_byte_for_byte", async () => {
  // AC12 — the policy is deployed with the function and prefixes every call.
  // If the prompt could drift from docs/PUBLISHING-POLICY.md, the policy you
  // read and the policy the model follows would be different documents.
  const d = deps({ take: () => Promise.resolve(queued(1)) });

  await runBatch(d.deps);

  const policy = await Deno.readTextFile(
    new URL("../../../docs/PUBLISHING-POLICY.md", import.meta.url),
  );
  assertEquals(d.calls[0].prompt.startsWith(policy), true);
});

Deno.test("budget_guard: the day's cap stops the batch", async () => {
  // AC16 — at 9,000 neurons the function stops taking items, the rest stay
  // queued, and the digest says so. Cloudflare refuses requests over the free
  // limit rather than charging, so without this a run fails halfway.
  const d = deps({
    take: () => Promise.resolve(queued(3)),
    neuronsSpentToday: () => Promise.resolve(8_980),
  });

  await runBatch(d.deps);

  assertEquals(d.written.outcomes.length, 0, "no item is started that will not fit");
  assertEquals(d.requeued.length, 3, "everything goes back on the queue");
  const closed = d.runs.at(-1) as { status: string };
  assertEquals(closed.status, "budget_reached");
});

Deno.test("budget_guard: spending is billed from the response, not estimated", async () => {
  // D7 — the guard bills from the token counts Workers AI returns. An estimate
  // that drifts low would walk the day straight past the cap.
  const d = deps({
    take: () => Promise.resolve(queued(1)),
    callModel: () => Promise.resolve({ json: published("i1"), tokensIn: 4_000, tokensOut: 2_000 }),
  });

  await runBatch(d.deps);

  const closed = d.runs.at(-1) as { neurons: number };
  // gemma-4: 9,091 in / 27,273 out per million.
  assertEquals(closed.neurons, Math.ceil((4_000 * 9_091 + 2_000 * 27_273) / 1_000_000));
});

Deno.test("curator_batch_requeues", async () => {
  // AC19 — the deadline is the stop condition, not the count. The free plan
  // allows 150s of wall clock, and a model call runs 10-30s, so a batch that
  // ran to its item count would be cut off mid-write.
  let clock = 0;
  const d = deps({
    take: () => Promise.resolve(queued(5)),
    now: () => clock,
    deadline: 100_000,
    callModel: () => {
      clock += 40_000;
      return Promise.resolve({ json: published(`i${d.written.outcomes.length + 1}`), tokensIn: 2500, tokensOut: 500 });
    },
  });

  await runBatch(d.deps);

  assertEquals(d.written.outcomes.length, 2, "two fit inside the deadline");
  assertEquals(d.requeued.length, 3, "three go back on the queue");
  const closed = d.runs.at(-1) as { status: string };
  assertEquals(closed.status, "ok", "stopping early is not a failure");
});

Deno.test("curator_batch_requeues: the retry respects the deadline too", async () => {
  // AC19 — found on mtb on 3 Dec: the 21:10 batch recorded two items, then its
  // worker was killed at the platform's 150s limit and its run row was left
  // "running". The deadline was checked before each item, but not before
  // AC12's retry, so an invalid answer late in a batch bought a second full
  // model call nobody had budgeted for. A retry that would pass the deadline
  // must not start: the item goes back on the queue, uncounted, and the batch
  // closes cleanly.
  let clock = 0;
  let calls = 0;
  const d = deps({
    take: () => Promise.resolve(queued(1)),
    now: () => clock,
    deadline: 100_000,
    callModel: () => {
      calls += 1;
      clock += 60_000;
      return Promise.resolve({ json: { outcome: "maybe" } as unknown as Curation, tokensIn: 2500, tokensOut: 90 });
    },
  });

  await runBatch(d.deps);

  assertEquals(calls, 1, "no retry once it would pass the deadline");
  assertEquals(d.requeued, [1], "the item goes back on the queue");
  assertEquals(d.retried.length, 0, "not counted as a failure");
  assertEquals(d.written.outcomes.length, 0, "nothing recorded for it");
  const closed = d.runs.at(-1) as { status: string; neurons: number };
  assertEquals(closed.status, "ok", "the batch closes cleanly");
  assertEquals(closed.neurons > 0, true, "the call that was made is still billed");
  assertEquals(clock <= 100_000, true, "the batch ends inside its deadline");
});

Deno.test("curator_batch_opens_its_run_row_before_the_first_call", async () => {
  // D8 — the pg_cron call reaches this function through pg_net, which gives up
  // after 5 seconds. Nobody is listening for the response, so a batch that
  // crashes leaves no HTTP error anywhere. The run row is the only evidence.
  const d = deps({
    take: () => Promise.resolve(queued(1)),
    callModel: () => Promise.reject(new Error("Workers AI timed out")),
  });

  await runBatch(d.deps).catch(() => {});

  assertEquals(d.runs.length >= 1, true, "a run row exists even though the batch failed");
  assertEquals(d.runs[0].status, "running");
});

Deno.test("curator_rescreens", async () => {
  // AC20 — the second screen catches what the first missed. The item in the
  // queue was screened by the gather and again by ingest; this is the last
  // chance before the text leaves the building.
  const leaky = [{
    msg_id: 1,
    private_item_id: "i1",
    source: "em_tracker.meetings",
    kind: "meeting",
    title: "Deploy notes",
    body: "Use key sbp_abcdef0123456789abcdef0123 for the staging deploy.",
  }];
  const d = deps({ take: () => Promise.resolve(leaky) });

  await runBatch(d.deps);

  assertEquals(
    d.calls[0].body.includes("sbp_abcdef0123456789abcdef0123"),
    false,
    "a secret never reaches the model call",
  );
  assertEquals(d.calls[0].body.includes("[redacted:"), true);
});

Deno.test("curator_publish_switch", async () => {
  // AC22 — with CURATOR_PUBLISH_ENABLED off, every item is flagged and
  // brain.items stays empty, whatever the model returned. This is the switch
  // D10 relies on: until the comparison against Claude passes, nothing
  // published by this model can be read by anyone.
  const d = deps({
    take: () => Promise.resolve(queued(2)),
    settings: { ...CURATOR_DEFAULTS, publishEnabled: false },
  });

  await runBatch(d.deps);

  assertEquals(d.written.items.length, 0, "nothing reaches the team layer");
  assertEquals(d.written.flags.length, 2, "every item is flagged instead");
  for (const outcome of d.written.outcomes) {
    assertEquals(outcome.outcome, "flagged");
  }
});

Deno.test("record is given the queue message id, not the item id", async () => {
  // pgmq.delete takes the message id (a bigint). Passing the item's uuid
  // made every record transaction roll back in production.
  const seen: number[] = [];
  const d = deps({
    take: () => Promise.resolve(queued(2)),
    record: (_curation, _items, msgId) => {
      seen.push(msgId);
      return Promise.resolve();
    },
  });

  await runBatch(d.deps);

  assertEquals(seen, [1, 2]);
});

Deno.test("the curator records under the queued item's id, whatever the model answers", async () => {
  // The model's source_item_id is not trusted: an invented or wrong id would
  // attach an outcome, and a published item, to the wrong private item.
  const d = deps({
    take: () => Promise.resolve(queued(1)),
    callModel: () => Promise.resolve({ json: published("WRONG"), tokensIn: 100, tokensOut: 100 }),
  });

  await runBatch(d.deps);

  assertEquals(d.written.outcomes.length, 1);
  assertEquals(d.written.outcomes[0].source_item_id, "i1");
});

Deno.test("the model is told which item it is curating", async () => {
  const d = deps({ take: () => Promise.resolve(queued(1)) });

  await runBatch(d.deps);

  assertEquals(d.calls[0].prompt.includes("source_item_id: i1"), true);
  assertEquals(d.calls[0].prompt.includes("kind: meeting"), true);
});

Deno.test("a batch that fails closes its run row as failed, not ok", async () => {
  // D8: the run row is the only evidence a batch ran. A row that says `ok`
  // after a failure hides the failure from `brain status`.
  const d = deps({
    take: () => Promise.resolve(queued(1)),
    record: () => Promise.reject(new Error("the transaction failed")),
  });

  await assertRejects(() => runBatch(d.deps));

  const closed = d.runs.find((r) => r.id === "run-1");
  assertEquals(closed?.status, "failed");
});

Deno.test("a failure reading the day's spend still closes the run row", async () => {
  const d = deps({ neuronsSpentToday: () => Promise.reject(new Error("db down")) });

  await assertRejects(() => runBatch(d.deps));

  const closed = d.runs.find((r) => r.id === "run-1");
  assertEquals(closed?.status, "failed");
});

Deno.test("the curator runs only for a caller with its trigger token", () => {
  // Deployed without Supabase's JWT check so pg_cron can call it, the
  // function would otherwise run a batch, and spend the neuron budget, for
  // anyone who knows its URL.
  const expected = "test-curator-token-not-a-real-one";
  const call = (headers: Record<string, string>) =>
    triggerAllowed(new Request("https://example.supabase.co/brain-curator", { method: "POST", headers }), expected);

  assertEquals(call({}), false, "no token");
  assertEquals(call({ [CURATOR_TOKEN_HEADER]: "" }), false, "empty token");
  assertEquals(call({ [CURATOR_TOKEN_HEADER]: "wrong" }), false, "wrong token");
  assertEquals(call({ Authorization: `Bearer ${expected}` }), false, "only its own header counts");
  assertEquals(call({ [CURATOR_TOKEN_HEADER]: expected }), true);
  assertEquals(triggerAllowed(new Request("https://x", { headers: { [CURATOR_TOKEN_HEADER]: "" } }), ""), false,
    "an unset expected token never matches");
});

Deno.test("curator_timeout: a failed model call is counted and retried later", async () => {
  // Failure modes: a call that times out goes back to the queue. It is counted,
  // so it cannot loop forever; a deadline or budget requeue is not counted.
  const d = deps({
    take: () => Promise.resolve(queued(1)),
    callModel: () => Promise.reject(new Error("Workers AI timed out")),
  });

  await runBatch(d.deps);

  assertEquals(d.retried.length, 1, "the failure is counted");
  assertEquals(d.requeued.length, 0, "and not put back uncounted");
  assertEquals(d.written.outcomes.length, 0);
});

Deno.test("curator_timeout: after 3 attempts the item is flagged", async () => {
  const third: QueuedItem = { ...queued(1)[0], failures: 2 };
  const d = deps({
    take: () => Promise.resolve([third]),
    callModel: () => Promise.reject(new Error("Workers AI timed out")),
  });

  await runBatch(d.deps);

  assertEquals(d.retried.length, 0, "no fourth attempt");
  assertEquals(d.written.flags.length, 1);
  assertEquals(d.written.outcomes[0].reason.startsWith("curator timeout"), true, d.written.outcomes[0].reason);
  assertEquals(d.written.outcomes[0].source_item_id, "i1");
  assertEquals(d.extras[0].attempt, 3);
});

Deno.test("curator_timeout: a refused request stops the batch cleanly", async () => {
  // Over the free limit Cloudflare refuses rather than charging. Every later
  // call would be refused too, so the batch stops and nothing is counted
  // against the items.
  let calls = 0;
  const d = deps({
    take: () => Promise.resolve(queued(3)),
    callModel: () => {
      calls += 1;
      return Promise.reject(new ModelRefused("Workers AI returned 429"));
    },
  });

  await runBatch(d.deps);

  assertEquals(calls, 1, "no call after the first refusal");
  assertEquals(d.requeued.length, 3, "all three go back, uncounted");
  assertEquals(d.retried.length, 0);
  const closed = d.runs.at(-1) as { status: string };
  assertEquals(closed.status, "budget_reached");
});

Deno.test("curator_rescreens: the re-screen's hits are recorded (AC20)", async () => {
  const leaky = [{
    ...queued(1)[0],
    body: "Use key sbp_abcdef0123456789abcdef0123 for the staging deploy. Item 1.",
  }];
  const d = deps({ take: () => Promise.resolve(leaky) });

  await runBatch(d.deps);

  assertEquals(d.extras.length, 1);
  assertEquals(d.extras[0].screenHits.length > 0, true, "screen_hits is updated");
  assertEquals(d.extras[0].attempt, 1);
});
