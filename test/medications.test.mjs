import { test } from "node:test";
import assert from "node:assert/strict";
import { fromTranscript } from "../lib/conversation.mjs";
import {
  reconcile,
  needsReview,
  nameResolved,
  doseResolved,
  displayName,
  unresolvedMedsFor,
  medicationGuidance,
  MEDICATION_SCHEMA,
} from "../lib/medications.mjs";
import { gradeMedications } from "../lib/grade-meds.mjs";

// RxNorm stand-in mirroring real API answers seen for these terms.
const DB = {
  lansoprazole: { rxcui: "17128", name: "lansoprazole" },
  azithromycin: { rxcui: "18631", name: "azithromycin" },
  clindamycin: { rxcui: "2582", name: "clindamycin" },
  risperdal: { rxcui: "152318", name: "Risperdal" },
};
const LEXICAL = {
  lenzaprazole: [{ rxcui: "17128", name: "lansoprazole", score: 7.6 }],
  zitramycin: [{ rxcui: "202975", name: "Vibramycin", score: 7.7 }],
  isiziromycin: [],
};
const rx = {
  exactMatch: async (n) => DB[n.toLowerCase()] ?? null,
  approximateMatches: async (n) => LEXICAL[n.toLowerCase()] ?? [],
};

const conversation = fromTranscript("test", "meds", {
  title: "t",
  segments: [
    "Keep taking the Lenzaprazole for heartburn.", // 0
    "Reduce it to 15 milligram daily.", // 1
    "I'd prescribe Zitramycin 250 milligrams.", // 2
    "No, not the isiziromycin, it interacts with Risperdal.", // 3
    "Clindamycin 300 milligrams three times a day.", // 4
    "Clindamycin, 500 milligrams, 300 milligrams.", // 5
    "Something called Florbex.", // 6
  ].map((text, i) => ({ text, start: i * 5, end: i * 5 + 4, speaker: "S" })),
});

const extracted = [
  { kind: "specific", spellings: ["Lenzaprazole"], contextGuess: "lansoprazole", contextReason: "for heartburn", role: "changed", roleDetail: "", doseStatements: [{ text: "15 milligram daily", unclear: false, evidence: [1] }], doseConflict: false, doseConflictNote: null, evidence: [0, 1] },
  { kind: "specific", spellings: ["Zitramycin", "isiziromycin"], contextGuess: "azithromycin", contextReason: "antibiotic", role: "not_chosen", roleDetail: "", doseStatements: [], doseConflict: false, doseConflictNote: null, evidence: [2, 3] },
  { kind: "specific", spellings: ["Risperdal"], contextGuess: null, contextReason: null, role: "existing", roleDetail: "", doseStatements: [], doseConflict: false, doseConflictNote: null, evidence: [3] },
  { kind: "specific", spellings: ["Clindamycin"], contextGuess: null, contextReason: null, role: "started", roleDetail: "", doseStatements: [{ text: "300 milligrams three times a day", unclear: false, evidence: [4] }, { text: "500 milligrams, 300 milligrams", unclear: true, evidence: [5] }], doseConflict: true, doseConflictNote: "300 vs 500", evidence: [4, 5] },
  { kind: "specific", spellings: ["Florbex"], contextGuess: null, contextReason: null, role: "unclear", roleDetail: "", doseStatements: [], doseConflict: false, doseConflictNote: null, evidence: [6] },
  { kind: "family", spellings: ["penicillin"], contextGuess: null, contextReason: null, role: "avoid", roleDetail: "", doseStatements: [], doseConflict: false, doseConflictNote: null, evidence: [3, 99] },
];

const review = await reconcile(conversation, extracted, rx);
const med = (name) => review.medications.find((m) => m.spellings.includes(name));

test("a spelling that is an RxNorm drug is clear; family terms skip the name check", () => {
  assert.equal(med("Risperdal").nameState, "clear");
  assert.equal(needsReview(med("Risperdal")), false);
  assert.equal(med("penicillin").nameState, "general");
  assert.deepEqual(med("penicillin").evidence, [3], "out-of-range evidence dropped");
});

test("garbled name with agreeing spelling and context is suggested, not applied", () => {
  const m = med("Lenzaprazole");
  assert.equal(m.nameState, "suggested");
  assert.deepEqual(m.suggestion, { name: "lansoprazole", rxcui: "17128", basis: "spelling_and_context", reason: "for heartburn" });
  assert.equal(m.heardAs, "Lenzaprazole", "transcript wording kept");
  assert.equal(displayName(m), "“Lenzaprazole” (name unclear)");
  assert.equal(needsReview(m), true);
});

test("a spelling match to a different drug is not trusted: context-only suggestion", () => {
  const m = med("Zitramycin");
  assert.equal(m.suggestion.name, "azithromycin");
  assert.equal(m.suggestion.basis, "context_only");
  assert.ok(m.lexicalMatches.some((l) => l.name === "Vibramycin"), "lexical match recorded but not suggested");
});

test("no context guess means unidentified, even if the word might be a drug", () => {
  const m = med("Florbex");
  assert.equal(m.nameState, "unidentified");
  assert.equal(m.suggestion, null);
});

test("owner yes resolves the name; no and unsure don't", () => {
  const m = structuredClone(med("Lenzaprazole"));
  m.ownerAnswer = { answer: "no" };
  assert.equal(nameResolved(m), false);
  m.ownerAnswer = { answer: "unsure" };
  assert.equal(nameResolved(m), false);
  m.ownerAnswer = { answer: "yes" };
  assert.equal(nameResolved(m), true);
  assert.equal(displayName(m), "lansoprazole");
});

test("conflicting or unclear amounts need a care-team note, not owner listening", () => {
  const m = structuredClone(med("Clindamycin"));
  assert.equal(nameResolved(m), true);
  assert.equal(doseResolved(m), false);
  m.ownerAnswer = { answer: "yes" };
  assert.equal(doseResolved(m), false, "listening doesn't settle a dose");
  m.careTeamNote = { text: "Pharmacist said 300 mg" };
  assert.equal(doseResolved(m), true);
});

test("items citing lines with unchecked medications are flagged for sharing", () => {
  assert.deepEqual(unresolvedMedsFor(review, [5]).map((m) => m.heardAs), ["Clindamycin"]);
  assert.deepEqual(unresolvedMedsFor(review, [3]).map((m) => m.heardAs).sort(), ["Zitramycin"]);
  assert.deepEqual(unresolvedMedsFor(review, [6]).map((m) => m.heardAs), ["Florbex"]);
  assert.deepEqual(unresolvedMedsFor(null, [1]), []);
});

test("prompt guidance forbids naming unconfirmed drugs and picking an amount", () => {
  const g = medicationGuidance(review);
  assert.match(g, /"Lenzaprazole": NAME UNCONFIRMED/);
  assert.doesNotMatch(g, /"Lenzaprazole":[^\n]*lansoprazole/, "suggestion is not leaked into prompts before the owner confirms");
  assert.match(g, /"Clindamycin": name is clear[^\n]*AMOUNTS CONFLICT/);
  assert.match(g, /"Risperdal": name is clear \(Risperdal\)\.$/m);
  assert.equal(medicationGuidance({ medications: [] }), "");
});

test("grader catches a dose that isn't in its cited line", () => {
  const bad = structuredClone(review);
  med("Clindamycin");
  bad.medications.find((m) => m.heardAs === "Clindamycin").doseStatements.push({ text: "450 milligrams", unclear: false, evidence: [4] });
  const failed = gradeMedications(bad, conversation).filter((c) => !c.pass).map((c) => c.name);
  assert.ok(failed.includes("every dose is quoted verbatim from its cited lines"));
  assert.deepEqual(gradeMedications(review, conversation).filter((c) => !c.pass), []);
});

test("medication schema meets structured-output rules", () => {
  const walk = (node) => {
    if (node.type === "object") {
      assert.equal(node.additionalProperties, false);
      assert.deepEqual([...node.required].sort(), Object.keys(node.properties).sort());
    }
    for (const v of Object.values(node.properties ?? {})) walk(v);
    if (node.items) walk(node.items);
    for (const v of node.anyOf ?? []) walk(v);
  };
  walk(MEDICATION_SCHEMA);
});

test("a spoken correction to an amount needs the care team even when it seems settled", async () => {
  const corrected = await reconcile(conversation, [
    { kind: "specific", spellings: ["Clindamycin"], contextGuess: null, contextReason: null, role: "started", roleDetail: "", doseStatements: [{ text: "500 milligrams, 300 milligrams", unclear: false, evidence: [5] }], doseConflict: false, doseConflictNote: null, doseCorrected: true, doseCorrectionNote: "500, then corrected to 300", evidence: [5] },
  ], rx);
  const m = corrected.medications[0];
  assert.equal(nameResolved(m), true);
  assert.equal(needsReview(m), true);
  assert.equal(doseResolved(m), false);
  assert.match(medicationGuidance(corrected), /AMOUNT CORRECTED in the recording \(500, then corrected to 300\)/);
  m.careTeamNote = { text: "Confirmed 300 mg" };
  assert.equal(needsReview(m), false);
});

test("a brand in the transcript and its generic as the guess count as the same drug", async () => {
  const rxWithIngredients = {
    exactMatch: async (n) => ({ risperdal: { rxcui: "152318", name: "Risperdal" }, risperidone: { rxcui: "35636", name: "risperidone" } })[n.toLowerCase()] ?? null,
    approximateMatches: async () => [],
    ingredients: async (id) => ({ 152318: ["35636"], 35636: ["35636"] })[id] ?? [],
  };
  const r = await reconcile(conversation, [
    { kind: "specific", spellings: ["Risperdal", "risperdol"], contextGuess: "risperidone", contextReason: "for schizophrenia", role: "existing", roleDetail: "", doseStatements: [], doseConflict: false, doseConflictNote: null, doseCorrected: false, doseCorrectionNote: null, evidence: [3] },
  ], rxWithIngredients);
  assert.equal(r.medications[0].nameState, "clear");
  assert.equal(needsReview(r.medications[0]), false);
});

// A transcript with word scores: `low` maps a line number to [position, word, score] entries.
function scoredConversation(lines, low) {
  return fromTranscript("test", "scored", {
    title: "t",
    segments: lines.map((text, i) => ({
      text,
      start: i * 5,
      end: i * 5 + 4,
      speaker: "S",
      ...(low[i] ? { lowConfidence: low[i].map(([at, word, confidence]) => ({ at, word, confidence })) } : {}),
    })),
  });
}
const plain = (spellings, evidence, doseStatements = []) => ({ kind: "specific", spellings, contextGuess: null, contextReason: null, role: "discussed", roleDetail: "", doseStatements, doseConflict: false, doseConflictNote: null, doseCorrected: false, doseCorrectionNote: null, evidence });

test("a real drug name whose every mention scored low is checked by listening", async () => {
  const conv = scoredConversation(
    ["Rashes, the severe clindamycin and the rest.", "She takes Risperdal.", "The Risperdal, sorry.", "And azithromycin's fine."],
    { 0: [[3, "clindamycin", 0.65]], 1: [[2, "Risperdal.", 0.82]], 3: [[1, "azithromycin's", 0.7]] },
  );
  assert.deepEqual(conv.segments[0].lowConfidence, [{ at: 3, word: "clindamycin", confidence: 0.65 }], "scores survive into the conversation record");
  const r = await reconcile(conv, [plain(["clindamycin"], [0]), plain(["Risperdal"], [1, 2]), plain(["azithromycin"], [3])], rx);
  const [once, twice, possessive] = r.medications;

  assert.equal(once.nameState, "suggested");
  assert.deepEqual(once.suggestion, { name: "clindamycin", rxcui: "2582", basis: "heard_unclearly", reason: null });
  assert.equal(needsReview(once), true);
  assert.match(medicationGuidance(r), /"clindamycin": NAME UNCONFIRMED/);
  assert.equal(twice.nameState, "clear", "one clear mention is enough");
  assert.equal(possessive.nameState, "suggested", "a possessive is still a mention of the drug");

  once.ownerAnswer = { answer: "yes" };
  assert.equal(displayName(once), "clindamycin");
  assert.equal(needsReview(once), false);
  assert.deepEqual(gradeMedications(r, conv).filter((c) => !c.pass), [], "the transcript's own word is not an unsupported suggestion");
});

test("an amount with a badly scored word is unclear; a slightly low score is not", async () => {
  const conv = scoredConversation(
    ["Levothyroxine. Okay. Hundred micrograms.", "Clindamycin 300 milligrams twice", "a day with food."],
    { 0: [[2, "Hundred", 0.24]], 1: [[3, "twice", 0.85]], 2: [[2, "with", 0.3]] },
  );
  const r = await reconcile(conv, [
    plain(["Levothyroxine"], [0], [{ text: "Hundred micrograms", unclear: false, evidence: [0] }]),
    plain(["Clindamycin"], [1], [{ text: "300 milligrams twice a day with food", unclear: false, evidence: [1] }]),
  ], { ...rx, exactMatch: async (n) => ({ levothyroxine: { rxcui: "10582", name: "levothyroxine" } })[n.toLowerCase()] ?? rx.exactMatch(n) });
  const [levo, clinda] = r.medications;
  assert.equal(levo.doseStatements[0].unclear, true);
  assert.equal(doseResolved(levo), false);
  assert.match(medicationGuidance(r), /"Levothyroxine": name is clear[^\n]*AMOUNT UNCLEAR/);
  assert.deepEqual(clinda.doseStatements[0], { text: "300 milligrams twice a day with food", unclear: false, evidence: [1, 2] }, "only the number and unit count, and 0.85 is not low enough");
  assert.equal(needsReview(clinda), false);
});

test("a dose phrase split across two transcript lines cites both", async () => {
  const { completeEvidence } = await import("../lib/medications.mjs");
  const conv = fromTranscript("test", "split", {
    title: "t",
    segments: ["you were mistakenly prescribed the higher", "dose.", "Something else."].map((text, i) => ({ text, start: i, end: i + 1, speaker: "S" })),
  });
  assert.deepEqual(completeEvidence(conv, "the higher dose", [0]), [0, 1]);
  assert.deepEqual(completeEvidence(conv, "the higher", [0]), [0], "already complete");
  assert.deepEqual(completeEvidence(conv, "500 milligrams", [0]), [0], "not found anywhere: left alone for the grader to catch");
});
