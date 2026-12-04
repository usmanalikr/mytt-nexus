# Handoff — MyTT Brain, Phase 0

Where the build stands, what is live, how to work on it safely, and what comes next. Read this after `CLAUDE.md` and before touching anything. The plan ([plan-phase-0.md](plan-phase-0.md)) is still the source of truth for scope and decisions; this file is the state of play around it.

**Last updated:** 4 Dec 2026, at `master` `0e6d24d` (PRs #1–#11 merged). Update it whenever the state below changes.

---

## 1. Status in one paragraph

Phase 0 is built, tested, deployed and running on Supabase project **mtb**. The gather has been run by hand twice (a 23-item sample, then a second run that found nothing new), the curator curated all 23, and the day's digest was written. **AC18 passes except its one-hour drain** (it took about 2 hours). **Nothing is published**: `CURATOR_PUBLISH_ENABLED` is off until the comparison check (AC17) passes, so every curated item is a flag waiting for review, and the brain's tools return empty answers except `status`. The next real milestone is the full backfill, then AC17, then switching publishing on.

---

## 2. What is live

### Supabase project

- **mtb**, ref `qhvdbmbxgrkolqddohzf`, region Seoul (`ap-northeast-2`), org `vpgqrlydccskjqzdthlk`. It also holds `em_tracker` and another app's tables, migrations and Edge Function secrets.
- Not "EM Tracker" (`bcvtpzteiakiyqpgxotb`) and not "usmanalikr's Project" (`gmoxfvtqszfmofvkqeyd`). The CLI's project picker defaults to the wrong one: always pass `--project-ref qhvdbmbxgrkolqddohzf`.

### Migrations (all applied by Usman in the SQL editor)

| File | What it adds | Notes |
|---|---|---|
| `20261125090000_brain_phase0.sql` | Both schemas, roles, RLS, queue, cron, search | Applied by hand, so it is **not** in `schema_migrations`. `db push` is refused (mtb's history has 15 migrations from another app); never run `migration repair`. The queue-sequence grants were also run by hand. |
| `20261204090000_brain_status.sql` | `brain.status()` (Q6) | |
| `20261204100000_brain_q7_tools.sql` | `brain.sprint()`, `brain.backlog_row()`, `brain.proposals`, `brain.propose_change()` (Q7) | |
| `20261204110000_brain_gather_runs.sql` | `brain_intake` may insert `gather` rows into `brain.runs` (Q8) | Must be applied **before** deploying the matching `brain-ingest`. |
| `20261204120000_brain_runs_times.sql` | Check `finished_at >= started_at` on `brain.runs` | Must be applied **after** deploying the matching `brain-ingest`. |

Each has a down file in `supabase/down/` (kept out of `migrations/` so the CLI never runs it).

**Hand-made state the migrations don't reproduce:** the cron job `brain-curator-every-10-min` was repointed with `cron.alter_job` to the literal curator URL (with a 1-second `pg_net` timeout) and is **active**. The phase 0 migration still reads `app.settings.curator_url`, which nothing sets, so a fresh install needs the same `alter_job` step.

### Edge Functions (all deployed with `--no-verify-jwt`)

| Function | Role | Guarded by |
|---|---|---|
| `brain-ingest` | Takes screened batches from `brain run`, stores private items, queues them, moves watermarks, records a `gather` run | `X-Brain-Ingest-Token` |
| `brain-curator` | Every 10 minutes, curates up to 3 queued items with Workers AI (Gemma), flags or publishes, writes the digest | `X-Brain-Curator-Token` (Vault `brain_curator_token`) |
| `brain-mcp` | The MCP service: `search`, `get`, `decisions`, `timeline`, `status`, `sprint`, `backlog_row`, `propose_change` | The caller's own Supabase sign-in (OAuth) |

### Settings and secrets (names only; values are never in the repo)

- Edge Function secrets: `BRAIN_INTAKE_DB_URL`, `BRAIN_CURATOR_DB_URL`, `BRAIN_INGEST_TOKEN`, `BRAIN_CURATOR_TOKEN`, `CF_ACCOUNT_ID`, `CF_API_TOKEN`, `CF_MODEL` (Gemma), `CURATOR_PUBLISH_ENABLED` (**off**). `CURATOR_BATCH_SIZE` is unset, so the default of 3 applies.
- Vault: `brain_curator_token`, read by the cron job.
- Exposed schemas: **`brain` only.** `brain_private` is deliberately not exposed (the plan's environment table says to expose both; that was not done, on purpose). Consequence: `brain digest`, `brain status` and `brain review` in the CLI cannot read `brain_private` through PostgREST as written.
- Auth: OAuth Server and Dynamic client registration are **on**. The consent page is a React route at `/oauth/consent` in EM Tracker's Keystone app (em-tracker#8, deployed at em-tracker-nine.vercel.app). It uses magic-link sign-in.
- `brain.members`: one row, Usman, tier 1, `is_owner`. Adding anyone else is out of Phase 0's scope.
- Local `.env` (git-ignored) holds `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `BRAIN_INGEST_TOKEN`. It has no `SUPABASE_ACCESS_TOKEN`.

### Connecting Claude to the brain

- `mytt-brain` is added to Claude Code at **user scope** (and at local scope for this folder, which wins here). Sign-in happens through `/mcp` → mytt-brain → Authenticate.
- **claude.ai custom connectors are disabled by the org**, so the brain is reachable from Claude Code only, unless an admin allows the URL.
- A session loads the tool list when it connects. After a redeploy that adds tools, start a new session (in the desktop app's Code tab, `/mcp reconnect` is not available).
- To call a tool from a session whose list is stale: `claude -p "Call the mytt-brain MCP tool named status…" --allowedTools mcp__mytt-brain__status` from this folder. It uses the stored sign-in.

---

## 3. Decisions made after sign-off

All are recorded in the plan's Queries table; read them there in full.

| # | Decision (date) |
|---|---|
| Q5 | The OAuth consent page lives in EM Tracker as a Keystone React route (3 Dec). |
| Q6 | A `status` tool on `brain-mcp` instead of requiring `SUPABASE_ACCESS_TOKEN`. Members see health only; the owner sees detail (4 Dec). |
| Q7 | `sprint`, `backlog_row` and `propose_change` brought into Phase 0. Links are found by mention (sprint name; `DEV-…` ids); there is no `brain.links` yet. Proposals are stored, never applied (4 Dec). |
| Q8 | `brain-ingest` records a `gather` run per batch (4 Dec). |
| Q4 | **Always the free way.** Never pay for Workers AI or anything else; the backfill takes its time and busy days carry over (4 Dec). |

Also: `docs/HANDOFF.md`, `supabase/tests/local/` and the test counts in `CLAUDE.md` are outside the plan's file allowlist and were added with Usman's say-so.

---

## 4. Measured, not estimated (3 Dec)

From the first gather's 23 items (short ones: tasks, chat messages, sheet rows) and the day's digest:

- **112.5 neurons an item** (2,588 for 23), against the 36–64 the plan estimated. **Inflated:** until 4 Dec every item paid for a retry, because the curator rejected answers without `source_item_id` (fixed). Re-measure; the real figure is likely about half. So **about 80 items a day** fit under the 9,000-neuron guard. D8 is updated.
- **45–55 seconds a model call**, against 10–30. With the 110-second batch deadline, a batch curates **2 items, not 3**; the third goes back on the queue.
- The full backfill (about 1,300 items) is therefore **about 16 days** on the free allowance.
- Steady state is close to the free limit: a day with more than about 80 new items carries over.
- Meetings and transcripts are longer: measure their cost on their first batch.

---

## 5. How to deploy (Usman runs these; sessions never do — D3)

1. **Migrations:** paste the file into the SQL editor on mtb. Not `db push`.
2. **Functions:** always run `scripts/prepare-functions.sh` first (it copies `contract/patterns.json` into `_shared/` and `docs/PUBLISHING-POLICY.md` into `brain-curator/policy.md`), then:
   ```bash
   npx supabase functions deploy <function> --no-verify-jwt --project-ref qhvdbmbxgrkolqddohzf
   ```
   Run it in a Terminal tab and answer **Yes**: run with `!` inside Claude, the confirmation prompt hangs.
3. **Order matters** when a migration and a function change together. Work out which side breaks if it goes first, and say so in the PR (Q8: migration first; the run-times check: function first).
4. Check the upload list: the curator must upload `policy.md`.
5. After deploying, verify from a session: the `status` tool, and `brain run --plan` (a read of the watermarks through `brain-ingest`).
6. Merge the PR promptly. Several times on 3–4 Dec mtb ran code that was only on a branch.

---

## 6. How to gather (`brain run`)

The gather is split in two because the sources are connector tools in a session, not Python libraries:

1. `set -a; . ./.env; set +a; .venv/bin/brain run --plan` prints each source's watermark.
2. The session reads each source through its connectors, then writes one inbox file per source with `brain.run.write_inbox(source, items, gathered_at=<time the reading STARTED>)`. Items follow `contract/inbox-item.schema.json`; set `project` to `MyTT` for in-scope sources, or ingest sends the item to review.
3. `brain run --dry` screens and shows what would be posted and redacted. Look at the redactions.
4. `brain run` posts, moves the watermarks, and moves the files to `inbox/posted/`. `inbox/` is git-ignored: gathered content never goes into git.

**Sources gathered so far** (the scope Usman approved on 3 Dec):

| Source | Where | Notes |
|---|---|---|
| `clickup.tasks` | ClickUp folder "MyTT - Phase 2" (`901816058688`) in Client Delivery | Tasks come from ClickUp because local sessions have no Supabase connector for `em_tracker.tasks`. Expect duplicates once `em_tracker.tasks` is gathered too. |
| `clickup.chat` | Channel "MyTT - Phase 2" (`356ak-184258`) | The **only approved channel**. Ask before adding another. |
| `sheet.backlog`, `sheet.user_stories`, `sheet.open_questions` | Sheet "MyTT Backlog" (`1r__CKMCAR1JBBPpUvlFnOTtnkHLemDa6TH2yIlyyu-A`), tabs Backlog, User Stories, Open Questions | Skip the `[Internal to Vatiqua]` tab. Sheet rows have no timestamps, so a gather re-reads them; unchanged rows are not re-queued. |

**Not gathered:** `em_tracker` meetings, items and transcripts (needs a session with the read-only Supabase connector, e.g. claude.ai web per `cloud-setup.md`); the "MyTT Gap Register" sheet and Google Docs (no source type fits; adding one is a plan change).

**Watermarks are at 23:00:53 UTC on 3 Dec** (`sheet.user_stories` at 20:40:25). The first gather was a sample, so **the full backfill must gather from the beginning on purpose and ignore the watermarks**, or everything older is skipped for good. Re-posting what is already stored is harmless: unchanged bodies are not re-queued.

---

## 7. How to test

| Suite | Command | Count |
|---|---|---|
| Python | `.venv/bin/python -m pytest` | 142 |
| Edge Functions | `deno test -A supabase/functions` | 111 |
| Contract | `python3 contract/check.py` | — |
| Database (official) | `supabase/tests/run.sh`, cloud environment only | 9 files |
| Database (Mac) | `supabase/tests/local/run-local.sh` | 110 checks, plus down/up for every later migration |

- pgTAP cannot be installed on the Mac (it was refused), so `supabase/tests/local/` carries a **stand-in** for the pgTAP functions the tests use. It ran all nine files for the first time on 4 Dec, including the original access-rule tests 00–03, which had never run. It is not pgTAP; the cloud run is still owed.
- The local cluster has no pgmq, pg_cron or pg_net, so queue grants and the cron job are only verifiable on mtb.
- Tests first, always: every change on 3–4 Dec added a test that failed before the fix.

---

## 8. Gotchas (learned the hard way)

- **Passwords in database URLs:** letters and digits only. `@ : / # ? %` break the URL, and a bad URL printed the password into mtb's function logs once.
- **`cron.job` can't be updated** by the postgres role: use `cron.alter_job`. `pgmq.create` is not safe to re-run.
- **Top-level-await import cycle:** each function's `index.ts` does `await import("./deps.ts")`. If `deps.ts` (or anything it loads) imports a *value* from `index.ts`, the worker hangs on boot. `brain-curator/startup.test.ts` guards this.
- **Edge Function secrets are project-wide** on mtb, shared with the other app.
- **`pg_net` from cron has a 1-second timeout,** so `net._http_response` shows null statuses for cron calls. That's harmless; the curator keeps running.
- **Supabase kills a worker at 150 seconds.** The curator's own deadline is 110 seconds, and is now checked before the AC12 retry too (PR #8).
- **`!` commands can't take input:** anything that prompts (`read -s`, the deploy confirmation) hangs. Use a Terminal tab.
- **Secrets never pass through the chat:** generate them with shell variables, `read -s` or `pbcopy` in the user's terminal.
- **The local `~/Desktop/projects/em-tracker` folder is a stale Next.js copy.** EM Tracker's real code is GitHub `usmanalikr/em-tracker` master (the Vite app "Keystone"). A leftover worktree may still sit at `~/Desktop/projects/em-tracker-oauth-consent`.
- **zsh doesn't word-split** a command stored in a variable; write multi-step shell probes as bash scripts.

---

## 9. Known gaps and open items

- **Every flag curated before the `source_item_id` fix (4 Dec) is an "invalid answer" flag, not a judgement.** Re-curate them once the fixed curator is deployed.

- **The curator's proposed items are dropped while publishing is off.** A flag keeps only the reason; the tier, title and body the model proposed are lost. Reviewing flags is therefore of limited use. Keeping them is a migration and curator change, not yet agreed.
- **The CLI's `status`, `digest` and `review` can't work on mtb:** they need `SUPABASE_ACCESS_TOKEN` (nothing obtains or renews it) and read `brain_private`, which isn't exposed. Use the `status` tool, and the SQL editor for digests and flags. Pointing `brain status` at `brain.status()` is a possible fix.
- **AC18's one-hour drain** isn't met: about 12 items an hour on the free tier. Relax it in the plan, or run the cron more often within the free limits.
- **The currency rule's false positive:** "…rs. 9." (the end of "reminders.") is read as rupees and redacted.
- **The original review's low findings:** the digest uses local time while the curator keys on UTC; `brain review` records edits as published and doesn't re-screen them; the Python and TypeScript screens differ on Unicode digits; AC9, AC11, AC13 and AC16 pass only through mocks; pgTAP gaps in AC8's tier-1 non-owner case and AC23's queue and cron checks.
- **The `brain-mcp` README** and the plan's environment table still describe exposing `brain_private`; mtb deliberately doesn't.
- **A sprint has no source of its own:** `sprint` matches sprint names in task text. Gathering ClickUp sprint lists (`clickup.sprints`) would help.

---

## 10. Next steps, in order

1. **Read the 23 flags' reasons** in the SQL editor (query below). It's the first look at the curator's judgement and decides whether step 2 is worth it.
2. **Decide whether to keep the curator's proposed items** with each flag.
3. **Decide AC18's one-hour target:** relax it, or run the cron every 5 minutes (still free).
4. **The full backfill**, from the beginning, ideally from a session with the read-only Supabase connector so `em_tracker` comes in. About 16 days of curation.
5. **The comparison check (AC17)** on 30 or more sources; then switch `CURATOR_PUBLISH_ENABLED` on and re-curate the flags. **This is when the brain starts answering.**
6. Smaller fixes: the currency false positive; `brain status` on `brain.status()`; whether the Gap Register and Docs become sources; one real pgTAP run in the cloud.
7. Later: one tier-3 teammate as a live test of the access rules, then the Phase 1 plan (team rollout, `brain.links`, `architecture`), and lifting the hold on slice 7, the scheduled gather.

**Read the flags** (owner only; paste into the SQL editor):

```sql
select p.source, coalesce(p.title, left(p.body, 60)) as item,
       o.outcome, o.attempt, o.reason as model_reason, f.flag_reason, o.created_at
from brain.outcomes o
join brain_private.items p on p.id = o.private_item_id
left join brain.flags f on f.private_item_id = o.private_item_id and f.resolved_at is null
order by o.created_at;
```

**Read the digest:**

```sql
select day, digest->'outcomes' as outcomes, digest->'neurons' as neurons,
       digest->'flags_waiting' as flags_waiting, digest->'publish_enabled' as publish_enabled
from brain_private.digests order by day desc limit 3;
```

---

## 11. Where the history is

- **This repository's PRs #1–#11** (github.com/usmanalikr/mytt-nexus): each body says why, what, how it was tested and how it was deployed.
- **Session transcripts** in `~/.claude/projects/-Users-phaedrasolution-Downloads-mytt-nexus/` on Usman's Mac:
  - `79ff88b0…`: the build's continuation from cloud session `cse_01XAYn6Zta7btfKNT9bbf1qZ`, the review (25 Nov), and the whole deploy to mtb with the consent page (3 Dec). Grep for "summary below covers" for its summaries.
  - `38aa61ba…`: 3–4 Dec: the first and second gathers, the status tool, Q7, the curator and gather fixes, the measured cost, and this handoff.
