// brain-mcp — how Claude reaches the team layer.
//
// The thing to understand about this function is how little it does. Every
// query runs as the signed-in caller, so the tier rules are enforced by
// Postgres, not here (D4). This file picks a tool, builds a query, hands it to
// a connection carrying the caller's own token, and writes an audit line. It
// holds no service key, and a bug in it cannot return a row the database would
// have refused that person.
//
// That is the whole security design, and it is why the tests check the shape
// of what comes back rather than the filtering: the filtering is the
// migration's job, and supabase/tests/00_brain_items_tier_visibility.sql is
// where it is proved.
//
// Slice 5 owns this file.

import { screenText } from "../_shared/screen.ts";

export interface QueryOptions {
  id?: string;
  query?: string;
  kinds?: string[];
  status?: string;
  since?: string;
  order?: "relevance" | "occurred_at";
  limit?: number;
}

export interface TeamItem {
  id: string;
  tier: number;
  kind: string;
  title: string;
  body: string;
  source_ref?: string | null;
  occurred_at?: string | null;
}

export interface McpDeps {
  userId: string;
  tierOf(userId: string): Promise<number | null>;
  query(options: QueryOptions): Promise<TeamItem[]>;
  /** brain.status(), as the caller. The database decides what is in it (Q6,
   *  AC24); NULL means the caller may see nothing. */
  status(): Promise<Record<string, unknown> | null>;
  /** A brain.* function, as the caller (Q7). NULL when it refused or failed:
   *  the tools never tell "you may not" from "there is nothing". */
  rpc(fn: string, args: Record<string, unknown>): Promise<unknown | null>;
  logAccess(row: Record<string, unknown>): Promise<void>;
  usesServiceKey: boolean;
}

export const TIER_LABELS: Record<number, string> = { 1: "governance", 2: "leads", 3: "delivery" };

const DEFAULT_LIMIT = 20;
const SNIPPET = 300;

export const TOOLS = [
  {
    name: "search",
    description:
      "Search the MyTT brain. Returns only what your tier allows; it never says that anything else exists.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words to look for." },
        kinds: { type: "array", items: { type: "string" } },
        since: { type: "string", description: "ISO date; only items on or after it." },
      },
      required: ["query"],
    },
  },
  {
    name: "get",
    description: "One item by id.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
  },
  {
    name: "decisions",
    description: "The decisions register. Agreed decisions by default; pass status for others.",
    inputSchema: {
      type: "object",
      properties: {
        topic: { type: "string" },
        status: { type: "string", enum: ["proposed", "agreed", "superseded"] },
      },
    },
  },
  {
    name: "timeline",
    description: "Everything about a topic, in date order.",
    inputSchema: {
      type: "object",
      properties: { topic: { type: "string" } },
      required: ["topic"],
    },
  },
  {
    name: "status",
    description:
      "Is the brain working? When the curator and the gather last ran and whether either has stalled, " +
      "how many items wait to be curated, and how fresh the sources are. The owner also sees recent runs, " +
      "open flags and each source.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "sprint",
    description:
      "A sprint's items, grouped by kind: blockers are its risks, status items its progress. " +
      "Leave the name out for the latest sprint. Only what your tier allows.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string", description: "For example \"Sprint 8\"." } },
    },
  },
  {
    name: "backlog_row",
    description:
      "A stakeholder-sheet row: the items made from it, and the items linked to it through the " +
      "ClickUp tickets it names. Only what your tier allows.",
    inputSchema: {
      type: "object",
      properties: {
        ref: { type: "string", description: "The row's sheet reference (e.g. Backlog!row3), or an item id from it." },
      },
      required: ["ref"],
    },
  },
  {
    name: "propose_change",
    description:
      "Propose a change to a ClickUp task, the stakeholder sheet or a ClickUp list. It is stored for " +
      "the owner to decide. Nothing is applied.",
    inputSchema: {
      type: "object",
      properties: {
        target_kind: { type: "string", enum: ["clickup_task", "sheet_row", "clickup_list"] },
        target_ref: { type: "string", description: "The task id, sheet row or list it is about." },
        change: { type: "string", description: "Exactly what should change." },
        reason: { type: "string", description: "Why." },
        sources: { type: "array", items: { type: "string" }, description: "Ids of brain items behind it." },
      },
      required: ["target_kind", "target_ref", "change", "reason"],
    },
  },
] as const;

const TARGET_KINDS = ["clickup_task", "sheet_row", "clickup_list"];

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function present(item: TeamItem) {
  return {
    id: item.id,
    title: item.title,
    // A snippet rather than the whole body: an answer is something to read in
    // a conversation, and `get` is there when the whole thing is wanted.
    snippet: item.body.length > SNIPPET ? item.body.slice(0, SNIPPET) + "…" : item.body,
    tier: TIER_LABELS[item.tier] ?? String(item.tier),
    source_ref: item.source_ref ?? null,
    occurred_at: item.occurred_at ?? null,
  };
}

function optionsFor(tool: string, args: Record<string, unknown>): QueryOptions {
  switch (tool) {
    case "search":
      return {
        query: args.query ? String(args.query) : undefined,
        kinds: Array.isArray(args.kinds) ? args.kinds.map(String) : undefined,
        since: args.since ? String(args.since) : undefined,
        limit: DEFAULT_LIMIT,
      };
    case "get":
      return { id: String(args.id ?? "") };
    case "decisions":
      return {
        query: args.topic ? String(args.topic) : undefined,
        kinds: ["decision"],
        // Agreed by default: a proposed decision read as settled is the
        // mistake the whole register exists to prevent.
        status: args.status ? String(args.status) : "agreed",
        limit: DEFAULT_LIMIT,
      };
    case "timeline":
      return {
        query: args.topic ? String(args.topic) : undefined,
        order: "occurred_at",
        limit: 100,
      };
    case "status":
      // Not a query over items: callStatus answers it. No options, so the
      // audit line carries no hash.
      return {};
    // Function tools (Q7): only the subject is kept, for the audit hash.
    case "sprint":
      return { query: args.name ? String(args.name) : undefined };
    case "backlog_row":
      return { id: String(args.ref ?? "") };
    case "propose_change":
      return { id: String(args.target_ref ?? "") };
    default:
      throw new Error(`unknown tool: ${tool}`);
  }
}

/** What the audit line is allowed to carry (AC15). A search term can be a
 *  person's name, so it is hashed; a hash still tells an audit that the same
 *  search ran twice, without repeating the name. */
async function auditLine(
  deps: McpDeps,
  tool: string,
  options: QueryOptions,
  rowCount: number,
): Promise<Record<string, unknown>> {
  const subject = options.query ?? options.id ?? "";
  return {
    user_id: deps.userId,
    tool,
    row_count: rowCount,
    query_sha256: subject ? await sha256Hex(subject) : null,
  };
}

export async function callTool(
  tool: string,
  args: Record<string, unknown>,
  deps: McpDeps,
): Promise<{ items: ReturnType<typeof present>[] }> {
  const options = optionsFor(tool, args);
  const rows = await deps.query(options);

  await deps.logAccess(await auditLine(deps, tool, options, rows.length));

  // No total, no "N results hidden", no error for a row that exists at a tier
  // the caller cannot see. An item they may not read must be indistinguishable
  // from one that does not exist — a count would itself be information
  // (DESIGN, "hidden, not blocked").
  return { items: rows.map(present) };
}

/** The status tool (Q6). What is in the answer is brain.status()'s decision,
 *  not this function's: it adds nothing and removes nothing (AC25). */
export async function callStatus(
  deps: McpDeps,
): Promise<{ status: Record<string, unknown> } | { items: [] }> {
  const status = await deps.status();
  await deps.logAccess(await auditLine(deps, "status", {}, status ? 1 : 0));
  // NULL reads exactly like every other tool's nothing.
  return status ? { status } : { items: [] };
}

/** sprint, backlog_row and propose_change (Q7). The database decides what is
 *  in an answer; these only shape the call, screen what will be stored, and
 *  log the call without content (AC28). */
export async function callFunctionTool(
  tool: "sprint" | "backlog_row" | "propose_change",
  args: Record<string, unknown>,
  deps: McpDeps,
): Promise<Record<string, unknown>> {
  const log = (rows: number) => auditLine(deps, tool, optionsFor(tool, args), rows).then(deps.logAccess);

  if (tool === "sprint") {
    const answer = await deps.rpc("sprint", { sprint_name: args.name ? String(args.name) : null });
    await log(answer ? 1 : 0);
    return answer ? { sprint: answer } : { items: [] };
  }

  if (tool === "backlog_row") {
    const answer = await deps.rpc("backlog_row", { ref: String(args.ref ?? "") });
    await log(answer ? 1 : 0);
    return answer ? { backlog_row: answer } : { items: [] };
  }

  // propose_change. What a person or an agent writes here is stored, so it is
  // screened first, like everything else that reaches the brain.
  const notStored = (error: string) => ({ proposal: null, error });
  const kind = String(args.target_kind ?? "");
  if (!TARGET_KINDS.includes(kind)) {
    await log(0);
    return notStored(`target_kind must be one of ${TARGET_KINDS.join(", ")}`);
  }
  const proposal = await deps.rpc("propose_change", {
    target_kind: kind,
    target_ref: screenText(String(args.target_ref ?? "")).body,
    change: screenText(String(args.change ?? "")).body,
    reason: screenText(String(args.reason ?? "")).body,
    sources: Array.isArray(args.sources) ? args.sources.map(String) : [],
  });
  await log(proposal ? 1 : 0);
  return proposal
    ? { proposal }
    : notStored("the proposal was not stored: check that every source is an item you can see");
}

const FUNCTION_TOOLS = ["sprint", "backlog_row", "propose_change"] as const;

// --- MCP over HTTP ---------------------------------------------------------

/** Enough of MCP to serve seven read-only tools and one that stores a
 *  proposal. Written out rather than taken
 *  from a library because jsr.io and npm are not reachable from every
 *  environment this runs in, and because the surface is this small. */
export async function handleRpc(
  body: { id?: unknown; method?: string; params?: Record<string, unknown> },
  deps: McpDeps,
): Promise<Record<string, unknown>> {
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id: body.id ?? null, result });
  const fail = (code: number, message: string) => ({
    jsonrpc: "2.0",
    id: body.id ?? null,
    error: { code, message },
  });

  switch (body.method) {
    case "initialize":
      return reply({
        protocolVersion: "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "mytt-brain", version: "0.1.0" },
      });

    case "tools/list":
      return reply({ tools: TOOLS });

    case "tools/call": {
      const name = String(body.params?.name ?? "");
      const args = (body.params?.arguments ?? {}) as Record<string, unknown>;
      if (!TOOLS.some((t) => t.name === name)) return fail(-32601, `unknown tool: ${name}`);

      // A caller with no membership row reads nothing, and is told nothing
      // about why. The database would refuse them anyway (AC7); this saves a
      // round trip and keeps the message identical to an empty result.
      const tier = await deps.tierOf(deps.userId);
      if (tier === null) {
        await deps.logAccess(await auditLine(deps, name, optionsFor(name, args), 0));
        return reply({ content: [{ type: "text", text: JSON.stringify({ items: [] }) }] });
      }

      const result = name === "status"
        ? await callStatus(deps)
        : (FUNCTION_TOOLS as readonly string[]).includes(name)
        ? await callFunctionTool(name as typeof FUNCTION_TOOLS[number], args, deps)
        : await callTool(name, args, deps);
      return reply({ content: [{ type: "text", text: JSON.stringify(result) }] });
    }

    case "ping":
      return reply({});

    default:
      return fail(-32601, `unknown method: ${body.method}`);
  }
}

if (import.meta.main) {
  const { serveWithCallerDeps } = await import("./deps.ts");
  await serveWithCallerDeps(handleRpc);
}
