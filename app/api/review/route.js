// Saves one review response from /review to data/review/responses.json, or to
// the database when there is one, keyed by item id (later answers replace
// earlier ones).
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { DATA_DIR } from "../../../lib/datadir.mjs";
import { usingDatabase, updateDoc } from "../../../lib/docstore.mjs";
import { json, error, readJson } from "../_lib/http.js";

const DIR = join(DATA_DIR, "review");
const FILE = join(DIR, "responses.json");

let queue = Promise.resolve();

export async function POST(request) {
  const body = await readJson(request);
  if (!body?.id || typeof body.id !== "string" || typeof body.response !== "object") return error(400, "bad_request", "id and response are required");
  const response = { ...body.response, at: new Date().toISOString() };
  if (usingDatabase()) {
    const total = await updateDoc("review", "responses", async (all) => {
      const next = { ...(all ?? {}), [body.id]: response };
      return { body: next, result: Object.keys(next).length };
    });
    return json({ saved: true, total });
  }
  const run = queue.then(async () => {
    await mkdir(DIR, { recursive: true });
    const all = JSON.parse(await readFile(FILE, "utf8").catch(() => "{}"));
    all[body.id] = response;
    await writeFile(FILE, JSON.stringify(all, null, 2));
    return Object.keys(all).length;
  });
  queue = run.catch(() => {});
  return json({ saved: true, total: await run });
}
