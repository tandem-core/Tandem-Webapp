import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.TANDEM_DATA_DIR = await mkdtemp(join(tmpdir(), "tandem-rx-"));
const rx = await import("../lib/rxnorm.mjs");

function fakeFetch(bodyFor) {
  const calls = [];
  const impl = async (url) => {
    calls.push({ url: String(url), at: Date.now() });
    return { ok: true, status: 200, json: async () => bodyFor(String(url)) };
  };
  return { calls, impl };
}

const exactBody = (url) =>
  url.includes("/properties.json")
    ? { properties: { rxcui: "35296", name: "ramipril", tty: "IN" } }
    : { idGroup: { rxnormId: ["35296"] } };

beforeEach(() => rx._resetRxNormForTests());

test("uses the documented exact-then-normalized search", async () => {
  const f = fakeFetch(exactBody);
  const hit = await rx.exactMatch("Ramipril", { fetchImpl: f.impl });
  assert.deepEqual(hit, { rxcui: "35296", name: "ramipril", tty: "IN" });
  assert.match(f.calls[0].url, /\/rxcui\.json\?name=Ramipril&search=2$/);
});

test("approximate lookup asks for active concepts and dedupes by RxCUI", async () => {
  const f = fakeFetch((url) =>
    url.includes("approximateTerm")
      ? { approximateGroup: { candidate: [{ rxcui: "17128", score: "7.6" }, { rxcui: "17128", score: "7.6" }, { rxcui: "999", score: "5" }] } }
      : { properties: { rxcui: url.match(/rxcui\/(\d+)/)[1], name: "x", tty: "IN" } },
  );
  const out = await rx.approximateMatches("Lenzaprazole", { max: 4, fetchImpl: f.impl });
  assert.deepEqual(out.map((o) => o.rxcui), ["17128", "999"]);
  assert.match(f.calls[0].url, /approximateTerm\.json\?term=Lenzaprazole&maxEntries=12&option=1$/);
});

test("cached answers are reused within 24 hours and refetched after", async () => {
  const f = fakeFetch(exactBody);
  let t = 1_000_000;
  const now = () => t;
  await rx.exactMatch("Ramipril", { fetchImpl: f.impl, now });
  await rx.exactMatch("Ramipril", { fetchImpl: f.impl, now });
  assert.equal(f.calls.length, 2, "one name lookup + one properties lookup");
  t += rx.CACHE_TTL_MS + 1;
  await rx.exactMatch("Ramipril", { fetchImpl: f.impl, now });
  assert.equal(f.calls.length, 4, "expired entries are fetched again");
});

test("bursts are paced under 20 requests per second and duplicates share a request", async () => {
  const f = fakeFetch(() => ({ idGroup: {} }));
  const names = Array.from({ length: 10 }, (_, i) => `drug${i}`);
  await Promise.all([...names, ...names].map((n) => rx.exactMatch(n, { fetchImpl: f.impl })));
  assert.equal(f.calls.length, 10, "overlapping identical lookups made one request each");
  const span = f.calls.at(-1).at - f.calls[0].at;
  const rate = (f.calls.length - 1) / (span / 1000);
  assert.ok(rate < 20, `rate was ${rate.toFixed(1)}/s`);
});
