import assert from "node:assert/strict";
import { it } from "vitest";
import { answerKey, askReports, replayAsk, restoreAnswer, visibleRows } from "../lib/data/askReports";
import type { Reports } from "../lib/data/reports";
import { answerTable } from "../lib/tables";

const projects = Array.from({ length: 6 }, (_, i) => ({
  id: String(i), name: `Project ${i}`, seconds: (6 - i) * 900, previousSeconds: i * 900,
}));
const client = { id: "c1", name: "Paper Mill", seconds: 18900, previousSeconds: 13500, internal: false, projects, contributors: [] };
const data: Reports = {
  orgName: "Sample", weekStart: "2030-04-08", previousWeekStart: "2030-04-01", previousThrough: "2030-04-03",
  current: { seconds: 18900, billableSeconds: 9000, approved: 0, unattributedSeconds: 0 },
  previous: { seconds: 13500, billableSeconds: 900, approved: 0, unattributedSeconds: 0 },
  clients: [client], people: [], teams: [], clientOptions: [],
  attribution: { autoSeconds: 18900, correctedSeconds: 0, unattributedSeconds: 0, inferredSeconds: 0, people: [] },
};

it("keeps a follow-up by subject without saving names, questions or figures, and rechecks scope", () => {
  const chat = replayAsk(data, ["Which client grew most?", "Show projects", "Who worked on it?", "Compare that with last week"]);
  for (const { answer } of chat) {
    const key = answerKey(answer)!;
    assert.doesNotMatch(key, /Paper Mill|Project |18900|worked/);
    assert.deepEqual(restoreAnswer(data, key), answer);
    assert.equal(restoreAnswer({ ...data, clients: [] }, key), undefined);
  }
  assert.equal(answerKey(askReports(data, "Guess next week")), undefined);
  assert.equal(restoreAnswer(data, "constructor"), undefined);
});

it("recounts the kept comparison using this report and exports only the selected view", () => {
  const comparison = replayAsk(data, ["Total hours", "Compare that with last week"])[1]!.answer;
  const key = answerKey(comparison)!;
  const changed = { ...data, current: { ...data.current, seconds: 22230 } };
  const fresh = restoreAnswer(changed, key)!;
  assert.equal(fresh.metric?.seconds, 22230);
  assert.match(fresh.text, /at this point last week/);
  const answer = askReports(data, "Which projects for Paper Mill?");
  const table = { view: "table", sort: "previousSeconds", dir: "desc" };
  assert.deepEqual(visibleRows(answer, table).map(r => r.name), projects.map(p => p.name).reverse());
  const exported = answerTable(data, answer, table);
  assert.equal(exported.rows.length, 6);
  assert.deepEqual(exported.rows[0]!.slice(-3).map(String), ["Project 5", "0.25", "1.25"]);
  assert.equal(answerTable(data, answer, { view: "chart" }).rows.length, 4);
  assert.deepEqual(visibleRows(answer, { view: "summary" }), [projects[0]]);
  assert.deepEqual(visibleRows(fresh, { view: "summary" }), []);
  assert.equal(answerTable(changed, fresh, { view: "summary" }).rows[0]!.at(-2)?.toString(), "6.18");
});

it("keeps fixed totals and whole-week approvals distinct from hours", () => {
  for (const question of ["total hours", "billable", "top people", "approvals", "unattributed"]) {
    const answer = askReports(data, question);
    assert.deepEqual(restoreAnswer(data, answerKey(answer)!), answer);
  }
  const approvals = answerTable(data, askReports(data, "approvals"), {});
  assert.deepEqual(approvals.rows[0]!.slice(-2), [0, 0]);
  assert.deepEqual(approvals.columns.slice(-2), ["Approved, 2030-04-08", "Approved, 2030-04-01"]);
});
