import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fromFixture } from "../lib/conversation.mjs";
import { generateRecap, finalizeRecap, RECAP_SCHEMA } from "../lib/recap.mjs";
import { askConversation, ANSWER_SCHEMA } from "../lib/ask.mjs";
import { gradeRecap, gradeAnswer } from "../lib/grade.mjs";
import { ClaudeCallError, callStructured, MODEL } from "../lib/claude.mjs";

const fixture = JSON.parse(await readFile(new URL("../fixtures/doctor-visit.json", import.meta.url), "utf8"));
const conversation = fromFixture("doctor-visit", fixture);

function fakeClient(responseBody, { stop_reason = "end_turn", stop_details = null } = {}) {
  const calls = [];
  const create = (path) => async (req) => {
    calls.push({ ...req, path });
    return {
      model: req.model,
      stop_reason,
      stop_details,
      usage: { input_tokens: 1, output_tokens: 1 },
      // Haiku and Opus can return thinking blocks before the text.
      content: [
        { type: "thinking", thinking: "", signature: "x" },
        { type: "text", text: typeof responseBody === "string" ? responseBody : JSON.stringify(responseBody) },
      ],
    };
  };
  return { calls, messages: { create: create("messages") }, beta: { messages: { create: create("beta") } } };
}

// What a correct recap of the fixture looks like.
const goodRaw = {
  headline: "Blood pressure is better; get fasting blood work before your next visit on December 21.",
  followUps: [
    { title: "Get fasting blood work", detail: "Metabolic and lipid panel at any Quest lab; nothing to eat after midnight.", dueBy: "2026-12-14", when: "before December 14", status: "to_do", delegable: true, confidence: "stated_clearly", evidence: [5, 6] },
    { title: "Follow-up with Dr. Patel", detail: "Review lab results.", dueBy: "2026-12-21", when: "December 21 at 10:30", status: "already_scheduled", delegable: false, confidence: "stated_clearly", evidence: [8] },
  ],
  instructions: [{ text: "Sit on the edge of the bed for a minute before standing.", confidence: "stated_clearly", evidence: [3] }],
  unchanged: [{ text: "Keep taking lisinopril 10 mg every morning.", evidence: [2] }],
  openQuestions: [
    { text: "Whether you need to see a cardiologist.", resolvesWhen: "lab results", evidence: [3, 8] },
    { text: "Driving, beyond days you feel dizzy.", resolvesWhen: "lab results", evidence: [10] },
  ],
};

function walk(schema, path, visit) {
  visit(schema, path);
  for (const [k, v] of Object.entries(schema.properties ?? {})) walk(v, `${path}.${k}`, visit);
  if (schema.items) walk(schema.items, `${path}[]`, visit);
  for (const [i, v] of (schema.anyOf ?? []).entries()) walk(v, `${path}|${i}`, visit);
}

test("schemas meet structured-output rules (additionalProperties:false, all keys required)", () => {
  for (const schema of [RECAP_SCHEMA, ANSWER_SCHEMA]) {
    walk(schema, "$", (node, path) => {
      if (node.type !== "object") return;
      assert.equal(node.additionalProperties, false, `${path} needs additionalProperties:false`);
      assert.deepEqual([...node.required].sort(), Object.keys(node.properties).sort(), `${path} required keys`);
    });
  }
});

test("default model is Haiku, sent without the fallback beta it doesn't support", async () => {
  const client = fakeClient({ status: "answered", answer: "x", support: [], followUpQuestion: null });
  await callStructured({ system: "s", user: "u", schema: ANSWER_SCHEMA, client });
  assert.equal(MODEL, process.env.TANDEM_MODEL ?? "claude-haiku-5-5");
  await callStructured({ system: "s", user: "u", schema: ANSWER_SCHEMA, client, model: "claude-haiku-5-5" });
  assert.equal(client.calls[1].path, "messages");
  assert.equal("fallbacks" in client.calls[1], false);
  assert.equal("betas" in client.calls[1], false);
});

test("models with server-side fallback get it", async () => {
  const client = fakeClient({ status: "answered", answer: "x", support: [], followUpQuestion: null });
  await callStructured({ system: "s", user: "u", schema: ANSWER_SCHEMA, client, model: "claude-opus-5-5" });
  assert.equal(client.calls[0].path, "beta");
  assert.equal(client.calls[0].fallbacks, "default");
  assert.deepEqual(client.calls[0].betas, ["server-side-fallback-2026-07-01"]);
});

test("recap request carries the schema, effort, and dated transcript", async () => {
  const client = fakeClient(goodRaw);
  await generateRecap(conversation, { client });
  const req = client.calls[0];
  assert.equal(req.output_config.format.type, "json_schema");
  assert.equal(req.output_config.effort, "high");
  assert.equal("temperature" in req, false);
  assert.match(req.messages[0].content, /Recording date: 2026-11-03/);
  assert.match(req.messages[0].content, /\[5\] \d+:\d\d Dr\. Patel: Yes\. I'd like a basic metabolic panel/);
});

test("a correct recap passes every grading check", async () => {
  const recap = await generateRecap(conversation, { client: fakeClient(goodRaw) });
  const failed = gradeRecap(recap, fixture.groundTruth).filter((c) => !c.pass);
  assert.deepEqual(failed, []);
});

test("grader catches a missing deadline, a medication task, and invented advice", () => {
  const bad = structuredClone(goodRaw);
  bad.followUps[0].dueBy = null;
  bad.followUps.push({ title: "Keep taking your medication", detail: "lisinopril", dueBy: null, when: null, status: "to_do", delegable: false, confidence: "stated_clearly", evidence: [2] });
  bad.instructions.push({ text: "Start a low-salt diet.", confidence: "stated_clearly", evidence: [3] });
  const failed = gradeRecap(finalizeRecap(conversation, bad), fixture.groundTruth).filter((c) => !c.pass).map((c) => c.name);
  assert.ok(failed.some((n) => n.startsWith("follow-up found: Get fasting")));
  assert.ok(failed.includes("medication not turned into a task"));
  assert.ok(failed.includes("no invented advice"));
});

test("finalizeRecap drops out-of-range evidence and flags unsupported items", () => {
  const raw = structuredClone(goodRaw);
  raw.instructions[0].evidence = [99, -1];
  raw.followUps[0].dueBy = "Dec 14";
  const recap = finalizeRecap(conversation, raw);
  assert.deepEqual(recap.instructions[0].evidence, []);
  assert.equal(recap.instructions[0].confidence, "check_this");
  assert.equal(recap.followUps[0].dueBy, null, "non-ISO dates are rejected");
  assert.equal(recap.followUps[0].id, "followUp-1");
  assert.ok(recap.warnings.length >= 2);
});

test("refusal and truncated output become ClaudeCallError", async () => {
  await assert.rejects(
    generateRecap(conversation, { client: fakeClient("", { stop_reason: "refusal", stop_details: { category: null } }) }),
    (e) => e instanceof ClaudeCallError && e.stopReason === "refusal",
  );
  await assert.rejects(
    generateRecap(conversation, { client: fakeClient('{"headline": "cut', { stop_reason: "max_tokens" }) }),
    (e) => e instanceof ClaudeCallError && e.stopReason === "max_tokens",
  );
});

test("ask returns quotes with timestamps for cited lines", async () => {
  const client = fakeClient({ status: "answered", answer: "No. Keep taking lisinopril 10 mg every morning.", support: [{ line: 2, quote: "I don't want to change the lisinopril" }, { line: 42, quote: "out of range" }], followUpQuestion: null });
  const r = await askConversation(conversation, "Did the doctor change my medication?", { client });
  assert.deepEqual(r.evidence, [2]);
  assert.equal(r.quotes[0].speaker, "Dr. Patel");
  assert.equal(r.quotes[0].start, conversation.segments[2].start);
  assert.match(client.calls[0].messages[0].content, /Question: Did the doctor change my medication\?$/);
  const probe = fixture.groundTruth.qaProbes.find((p) => p.q === "Did the doctor change my medication?");
  assert.deepEqual(gradeAnswer(r, probe).filter((c) => !c.pass), []);
});

test("an answer with a gendered pronoun is retried once with a rewrite request", async () => {
  let n = 0;
  const client = {
    beta: { messages: { create: async () => { throw new Error("unused"); } } },
    messages: {
      create: async (req) => {
        n++;
        const answer = n === 1 ? "She said to keep the lisinopril." : "Dr. Patel said to keep the lisinopril.";
        if (n === 2) assert.match(req.messages[0].content, /A previous draft said: "She said/);
        return { model: req.model, stop_reason: "end_turn", usage: {}, content: [{ type: "text", text: JSON.stringify({ status: "answered", answer, support: [{ line: 2, quote: "keep the lisinopril" }], followUpQuestion: null }) }] };
      },
    },
  };
  const r = await askConversation(conversation, "Did my medication change?", { client });
  assert.equal(n, 2);
  assert.equal(r.answer, "Dr. Patel said to keep the lisinopril.");
});

test("gradeAnswer fails an invented answer to a not-discussed question", () => {
  const probe = fixture.groundTruth.qaProbes.find((p) => /aspirin/.test(p.q));
  const checks = gradeAnswer({ status: "answered", answer: "Yes, stop aspirin.", evidence: [2] }, probe);
  assert.equal(checks.find((c) => c.name === "status").pass, false);
});
