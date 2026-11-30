import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSrt, clipCues, parseCsv, parseTimestamp } from "../lib/srt.mjs";

const SRT = `﻿1\r\n00:00:00,000 --> 00:00:03,000\r\nIntro\r\n\r\n2\r\n00:00:09,000 --> 00:00:12,000\r\nStraddles the cut\r\n\r\n3\r\n00:00:13,000 --> 00:00:17,500\r\nInside\r\ntwo lines\r\n\r\n`;

test("parses SRT with BOM, CRLF and multi-line cues", () => {
  const cues = parseSrt(SRT);
  assert.equal(cues.length, 3);
  assert.deepEqual(cues[2], { start: 13, end: 17.5, text: "Inside two lines" });
});

test("clipCues keeps cues by midpoint and shifts to clip time", () => {
  // Cue 2 spans 9-12s (midpoint 10.5): kept for a cut at 10.4, dropped at 10.55.
  const cues = clipCues(parseSrt(SRT), 10.4, 20);
  assert.deepEqual(cues.map((c) => c.text), ["Straddles the cut", "Inside two lines"]);
  assert.equal(cues[0].start, 0);
  assert.ok(Math.abs(cues[1].start - 2.6) < 1e-9);
  assert.deepEqual(clipCues(parseSrt(SRT), 10.55, 20).map((c) => c.text), ["Inside two lines"]);
  assert.equal(clipCues(parseSrt(SRT), 0).length, 3, "open-ended clip keeps everything");
});

test("timestamps accept . or , and short fractions", () => {
  assert.equal(parseTimestamp("00:01:02.99"), 62.99);
  assert.equal(parseTimestamp("00:00:10,5"), 10.5);
});

test("CSV handles quoted commas and BOM", () => {
  const rows = parseCsv('﻿id,notes,status\nA,"x, y and ""z""",OK\r\nB,plain,NO\n');
  assert.deepEqual(rows, [
    { id: "A", notes: 'x, y and "z"', status: "OK" },
    { id: "B", notes: "plain", status: "NO" },
  ]);
});
