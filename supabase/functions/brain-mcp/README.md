# Connecting Claude to the brain

The MCP service is an Edge Function at:

```
https://<project-ref>.supabase.co/functions/v1/brain-mcp
```

It has eight tools — `search`, `get`, `decisions`, `timeline`, `status`,
`sprint`, `backlog_row` and `propose_change` — and returns only what your tier
allows. It never says that anything exists at a
tier you cannot see, so an item you may not read looks exactly like one that is
not there.

`status` says whether the brain is working: when the curator and the gather
last ran and whether either has stalled, how many items wait to be curated, and
how fresh the sources are. The owner also sees the last five runs with their
errors, the open flag count, each source and the database size. It is answered
by `brain.status()` in the database, which decides what each caller sees (Q6).

`sprint` and `backlog_row` (Q7) group published items by the sprint their
source names, or by the stakeholder-sheet row and the ClickUp tickets it names.
Phase 0 has no links table, so these links are found by mention. `sprint` with
no name takes the latest sprint. `propose_change` stores a suggested change to a
ClickUp task, the sheet or a list, screened first. Nothing is ever applied, and
only you and the owner can read your proposals.

## Before it will work

1. **Apply the migrations** (every file in `supabase/migrations/`, in order), and give yourself a row in `brain.members`:

   ```sql
   insert into brain.members (user_id, tier, is_owner)
   values ('<your auth.users id>', 1, true);
   ```

   Without a row you read nothing. That is the intended behaviour for someone
   who has signed in but has not been added (AC7), and it looks identical to an
   empty brain, so check this first if every answer comes back empty.

2. **Expose the schemas.** Supabase dashboard → API settings → exposed
   schemas: add `brain`. PostgREST serves no schema that is not on that list,
   and without it every query here returns a 404 about the schema not
   existing. Exposing it weakens nothing — row level security still decides
   every row.

3. **Turn on the OAuth server.** Dashboard → Authentication → OAuth Server.
   Enable dynamic client registration, or register a client by hand for each
   place you want to connect from.

4. **Deploy:**

   ```bash
   supabase functions deploy brain-mcp --no-verify-jwt
   ```

   `--no-verify-jwt` because an MCP client's first request carries no token:
   it asks `/.well-known/oauth-protected-resource` where to sign in, and the
   gateway's JWT check would refuse it before this function could answer. The
   function still refuses every tool call without a token, and each query runs
   as the caller.

## Connecting

### claude.ai

Settings → Connectors → Add custom connector, and give it the URL above. The
sign-in happens in the browser: Claude finds the authorisation server through
`/.well-known/oauth-protected-resource`, which this function serves.

### Claude Code

```bash
claude mcp add --transport http mytt-brain https://<project-ref>.supabase.co/functions/v1/brain-mcp
```

Then `/mcp` in a session to sign in.

### Claude Desktop

Settings → Connectors → Add custom connector, same URL.

## What it does not do

- **No writing.** Nothing here changes the brain. Publishing a flagged item is
  `brain review`, deliberately: the one place a person is required.
- **No private store.** `brain_private` is the owner's alone and is not served
  here at any tier (AC8). The digest is read with `brain digest`.
- **No ranking yet.** Full-text search over `brain.items`, ordered by date
  rather than by relevance — ranking through PostgREST needs an RPC, and a few
  hundred items are found without it. Worth revisiting when the brain is
  bigger.

## What it records

Every call writes one line to `brain.access_log`: who asked, which tool, how
many rows came back, and when. Not the results, and **not the query** — a
search term can carry a person's name, so only a SHA-256 of it is stored. The
hash still tells an audit that the same search ran twice without repeating what
was searched for (AC15).

Only the owner can read that log.
