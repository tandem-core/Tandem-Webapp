// Run actual route handlers against an isolated store, without starting a server.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import vm from "node:vm";
import ts from "typescript";

const directory = await mkdtemp(join(tmpdir(), "tandem-todos-"));
process.env.TANDEM_DATA_DIR = directory;
const store = await import("../lib/store.mjs");
async function load(filename) {
  filename = resolve(filename);
  const source = readFileSync(filename, "utf8");
  const imports = new Map();
  for (const match of source.matchAll(/from\s+["']([^"']+)["']/g)) {
    const target = resolve(dirname(filename), match[1]);
    imports.set(match[1], target.endsWith(".mjs") ? await import(pathToFileURL(target)) : await load(target));
  }
  const exports = {};
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
    { exports, require: (id) => imports.get(id), Response, URL, process }, { filename });
  return exports;
}
const request = (path, body) => new Request(`http://localhost${path}`, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
try {
  const home = await load("app/api/home/route.js");
  const todos = await load("app/api/visits/[slug]/todos/route.js");
  const id = "test:new-api-visit";
  const slug = store.slugFor(id);
  await store.saveConversation({ id, sourceId: "test-visit", title: "A newly recorded visit", recordedAt: "2026-12-01T00:00:00Z", segments: [] });
  await store.saveRecap({ conversationId: id, followUps: [
    { id: "followUp-1", title: "Call the office", detail: "Ask about the next visit", status: "to_do", dueBy: null, when: "Next week" },
    { id: "followUp-hidden", title: "Hidden item", hidden: true, status: "to_do" },
  ] });
  const read = async () => (await home.GET(request("/api/home?include=action-items"))).json();
  let data = await read();
  assert.equal(data.actionItems.length, 1);
  assert.equal(data.actionItems[0].title, "Call the office");
  assert.equal(data.actionItems[0].visitHref, "/demo/visits#visit-test-visit");
  assert.equal(data.actionItems[0].completed, false);
  const params = { params: Promise.resolve({ slug }) };
  for (const completed of [true, false]) {
    const response = await todos.POST(request("/", { itemId: "followUp-1", completed }), params);
    assert.equal(response.status, 200);
    data = await read();
    assert.equal(data.actionItems[0].completed, completed, "Checkbox choice persists across a fresh API read");
    assert.equal(data.visits[0].todoCount, completed ? 0 : 1);
  }
  assert.equal((await todos.POST(request("/", { itemId: "followUp-1", completed: "yes" }), params)).status, 400);
  assert.equal((await todos.POST(request("/", { itemId: "followUp-hidden", completed: true }), params)).status, 400);
  assert.equal((await todos.POST(request("/", { itemId: "missing", completed: true }), params)).status, 400);
  assert.equal((await (await home.GET(request("/api/home"))).json()).actionItems, undefined, "Default phone API response remains unchanged");
  console.log("Action-items API checks passed: new visit, hidden-item filtering, completion, reopening, validation, and unchanged default home response.");
} finally {
  await rm(directory, { recursive: true, force: true });
}
