// AC28 — the sprint, backlog_row and propose_change tools (Q7).
//
// What each caller may see, and who may propose, is decided in the database:
// supabase/tests/05_brain_sprint_and_backlog_row.sql (AC26) and
// 06_brain_proposals.sql (AC27) prove that. These tests pin down the tool
// side: the database's answer is passed through, a proposal is screened before
// it is stored, a non-member is answered like every other tool answers them,
// and the access log carries no content.
//
// It fails until the Q7 tools exist.

import { assertEquals } from "../_shared/testing.ts";
import { handleRpc, type McpDeps, TOOLS } from "./index.ts";

const MEMBER = "00000000-0000-0000-0000-000000000003";
const STRANGER = "00000000-0000-0000-0000-000000000009";

const SPRINT = {
  sprint: "Sprint 8 (11/24 - 12/7)",
  by_kind: { blocker: [{ id: "i1", kind: "blocker", title: "QA blocked on staging" }] },
};
const BACKLOG_ROW = { row: [{ id: "i2", kind: "scope", title: "Forms need sign-in" }], linked: [] };

interface Call {
  fn: string;
  args: Record<string, unknown>;
}

function deps(userId: string, answers: Record<string, unknown> = {}) {
  const log: Record<string, unknown>[] = [];
  const calls: Call[] = [];
  const d: McpDeps = {
    userId,
    tierOf: (uid) => Promise.resolve(uid === MEMBER ? 3 : null),
    query: () => Promise.resolve([]),
    status: () => Promise.resolve(null),
    rpc: (fn, args) => {
      calls.push({ fn, args });
      return Promise.resolve(fn in answers ? answers[fn] : null);
    },
    logAccess: (row) => {
      log.push(row);
      return Promise.resolve();
    },
    usesServiceKey: false,
  };
  return { deps: d, log, calls };
}

async function call(d: McpDeps, name: string, args: Record<string, unknown>) {
  const reply = await handleRpc({ id: 1, method: "tools/call", params: { name, arguments: args } }, d);
  const result = reply.result as { content: { text: string }[] };
  return JSON.parse(result.content[0].text);
}

const PROPOSAL_ARGS = {
  target_kind: "clickup_task",
  target_ref: "DEV-39913",
  change: "Move to Sprint 9. Contact jane.doe@example.com or call +1 868 555 0142.",
  reason: "Blocked on H1; token sk-live_abcdefghijklmnop1234 was in the log.",
  sources: ["11111111-1111-1111-1111-111111111111"],
};

Deno.test("mcp_q7_tools: the three tools are listed", () => {
  const names = TOOLS.map((t) => t.name);
  for (const name of ["sprint", "backlog_row", "propose_change"]) {
    assertEquals(names.includes(name as never), true, `${name} is listed`);
  }
});

Deno.test("mcp_q7_tools: sprint passes the database's answer through", async () => {
  const { deps: d, calls } = deps(MEMBER, { sprint: SPRINT });
  assertEquals(await call(d, "sprint", { name: "Sprint 8" }), { sprint: SPRINT });
  assertEquals(calls, [{ fn: "sprint", args: { sprint_name: "Sprint 8" } }]);
});

Deno.test("mcp_q7_tools: sprint with no name asks for the latest", async () => {
  const { deps: d, calls } = deps(MEMBER, { sprint: SPRINT });
  await call(d, "sprint", {});
  assertEquals(calls, [{ fn: "sprint", args: { sprint_name: null } }]);
});

Deno.test("mcp_q7_tools: backlog_row passes the database's answer through", async () => {
  const { deps: d, calls } = deps(MEMBER, { backlog_row: BACKLOG_ROW });
  assertEquals(await call(d, "backlog_row", { ref: "Backlog!row3" }), { backlog_row: BACKLOG_ROW });
  assertEquals(calls, [{ fn: "backlog_row", args: { ref: "Backlog!row3" } }]);
});

Deno.test("mcp_q7_tools: a NULL from the database reads as empty", async () => {
  const { deps: d } = deps(MEMBER);
  assertEquals(await call(d, "sprint", { name: "Sprint 99" }), { items: [] });
  assertEquals(await call(d, "backlog_row", { ref: "Backlog!row999" }), { items: [] });
});

Deno.test("mcp_q7_tools: a non-member gets the same empty answer, and nothing is asked", async () => {
  for (const [name, args] of [["sprint", {}], ["backlog_row", { ref: "x" }], ["propose_change", PROPOSAL_ARGS]] as const) {
    const { deps: d, calls } = deps(STRANGER);
    assertEquals(await call(d, name, args), { items: [] }, name);
    assertEquals(calls.length, 0, `${name} asked the database for a non-member`);
  }
});

Deno.test("mcp_q7_tools: a proposal is screened before it is stored", async () => {
  const { deps: d, calls } = deps(MEMBER, { propose_change: { id: 7, status: "pending" } });
  const answer = await call(d, "propose_change", PROPOSAL_ARGS);

  assertEquals(answer, { proposal: { id: 7, status: "pending" } });
  assertEquals(calls.length, 1);
  const stored = calls[0].args;
  assertEquals(calls[0].fn, "propose_change");
  assertEquals(stored.target_kind, "clickup_task");
  assertEquals(stored.target_ref, "DEV-39913");
  assertEquals(stored.sources, PROPOSAL_ARGS.sources);
  for (const leaked of ["jane.doe@example.com", "555 0142", "sk-live_abcdefghijklmnop1234"]) {
    assertEquals(String(stored.change).includes(leaked) || String(stored.reason).includes(leaked), false,
      `${leaked} reached the store`);
  }
  assertEquals(String(stored.change).includes("Move to Sprint 9."), true, "the change itself survives");
});

Deno.test("mcp_q7_tools: a refused proposal says it was not stored", async () => {
  const { deps: d } = deps(MEMBER);
  const answer = await call(d, "propose_change", PROPOSAL_ARGS);
  assertEquals(answer.proposal, null);
  assertEquals(typeof answer.error, "string");
});

Deno.test("mcp_q7_tools: an unknown target kind is refused before the database", async () => {
  const { deps: d, calls } = deps(MEMBER, { propose_change: { id: 1 } });
  const answer = await call(d, "propose_change", { ...PROPOSAL_ARGS, target_kind: "production_database" });
  assertEquals(answer.proposal, null);
  assertEquals(calls.length, 0);
});

Deno.test("mcp_q7_tools: each call is logged without content", async () => {
  const { deps: d, log } = deps(MEMBER, { sprint: SPRINT, backlog_row: BACKLOG_ROW, propose_change: { id: 7 } });
  await call(d, "sprint", { name: "Sprint 8" });
  await call(d, "backlog_row", { ref: "Backlog!row3" });
  await call(d, "propose_change", PROPOSAL_ARGS);

  assertEquals(log.map((l) => l.tool), ["sprint", "backlog_row", "propose_change"]);
  for (const line of log) {
    assertEquals(Object.keys(line).sort(), ["query_sha256", "row_count", "tool", "user_id"]);
    const text = JSON.stringify(line);
    for (const content of ["Sprint 8", "Backlog!row3", "Move to Sprint 9", "DEV-39913"]) {
      assertEquals(text.includes(content), false, `${content} reached the access log`);
    }
  }
});
