// Imports the trimmed test clips in "test assets/usable_assets" as Tandem
// conversations: Whisper SRT cues inside each cut window become segments on the
// clip's own timeline, and the clip MP3 becomes the conversation's audio.
//   npm run import-clips                 import all EXPORTED rows of cut_plan.csv
//   npm run import-clips -- --recap      also run the medication check and recap (Claude calls)
//
// Whisper output has no speaker labels, so every line is "Speaker".
import { readFile, readdir, copyFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, basename } from "node:path";
import { parseSrt, clipCues, parseCsv, parseTimestamp } from "../lib/srt.mjs";
import { fromTranscript } from "../lib/conversation.mjs";
import { saveConversation, slugFor } from "../lib/store.mjs";
import { processConversation } from "../lib/pipeline.mjs";

const ROOT = "test assets";

// Plain titles for the app. Clip 01 (heartburn review, an older adult) is the
// strongest demo, so it is dated most recent and home opens on it.
const TITLES = {
  "01_medication_shared_decision": "Heartburn medicine review",
  "02_methotrexate_full_consultation": "Starting methotrexate for arthritis",
  "03_prescription_refill_counseling": "Blood pressure refill check",
  "04_antibiotic_interaction_doctor_pharmacist": "Antibiotic for strep throat",
  "05_anticoagulant_medication_error": "Blood thinner dose mistake",
  "06_three_party_screening_consultation": "Cervical screening discussion",
};
const withRecap = process.argv.includes("--recap");

// The cut plan's paths predate a folder reshuffle; find files by name instead.
async function indexFiles(dir) {
  const out = new Map();
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) for (const [k, v] of await indexFiles(p)) out.set(k, v);
    else out.set(entry.name, p);
  }
  return out;
}

const files = await indexFiles(ROOT);
const plan = parseCsv(await readFile(join(ROOT, "usable_assets", "cut_plan.csv"), "utf8"));
const rows = plan.filter((r) => r.status === "EXPORTED");
await mkdir("data/audio", { recursive: true });

for (const [i, row] of rows.entries()) {
  const srtPath = files.get(basename(row.source_srt.replace(/\\/g, "/")));
  const clipPath = files.get(basename(row.output.replace(/\\/g, "/")));
  if (!srtPath || !clipPath) {
    console.warn(`skip ${row.clip}: ${!srtPath ? "SRT" : "clip audio"} not found`);
    continue;
  }
  const start = parseTimestamp(row.start);
  const end = row.end === "EOF" ? Infinity : parseTimestamp(row.end);
  const cues = clipCues(parseSrt(await readFile(srtPath, "utf8")), start, end);

  const title = TITLES[row.clip] ?? row.clip.replace(/^\d+_/, "").replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
  const conversation = fromTranscript("clip", row.clip, {
    title,
    // A week apart, clip 01 most recent, so home opens on the best demo.
    recordedAt: new Date(Date.UTC(2026, 10, 3 - 7 * i, 15)).toISOString(),
    durationSec: Number.isFinite(end) ? Math.round(end - start) : null,
    segments: cues.map((c) => ({ ...c, speaker: "SPEAKER", speakerName: "Speaker" })),
  });
  conversation.notes = row.notes;
  await saveConversation(conversation);
  const audioDest = join("data/audio", `${slugFor(conversation.id)}.mp3`);
  await copyFile(clipPath, audioDest);
  console.log(`${row.clip}: ${conversation.segments.length} lines, audio -> ${audioDest}`);

  if (withRecap) {
    const { recap, medications } = await processConversation(conversation, { reuseMedications: true });
    console.log(`  recap: ${recap.followUps.length} follow-up(s); medications: ${medications.medications.length}`);
  }
}
if (!existsSync("data/audio")) console.warn("no audio copied");
