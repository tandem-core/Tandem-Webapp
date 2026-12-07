// Copies the current visits into demo-data/, the dataset a deployment starts
// from (see lib/datadir.mjs). Includes conversations, recaps, medication checks
// and the audio they reference; resets help requests, answers and edits.
//   npm run export-demo
// Commit demo-data/ afterwards. Only real-voice recordings belong in it.
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";

const SRC = "data";
const OUT = "demo-data";

await rm(OUT, { recursive: true, force: true });
for (const dir of ["conversations", "recaps", "medications", "audio"]) await mkdir(join(OUT, dir), { recursive: true });

const files = (await readdir(join(SRC, "conversations"))).filter((f) => f.endsWith(".json"));
let audioCount = 0;
for (const f of files) {
  const slug = f.replace(/\.json$/, "");
  await cp(join(SRC, "conversations", f), join(OUT, "conversations", f));

  if (existsSync(join(SRC, "recaps", f))) {
    const recap = JSON.parse(await readFile(join(SRC, "recaps", f), "utf8"));
    for (const section of ["followUps", "instructions", "unchanged", "openQuestions"]) {
      for (const item of recap[section] ?? []) {
        if (item.original) Object.assign(item, item.original);
        delete item.original;
        delete item.editedByOwner;
        delete item.hidden;
      }
    }
    delete recap.reviewedAt;
    await writeFile(join(OUT, "recaps", f), JSON.stringify(recap, null, 2));
  }

  if (existsSync(join(SRC, "medications", f))) {
    const meds = JSON.parse(await readFile(join(SRC, "medications", f), "utf8"));
    for (const m of meds.medications) {
      m.ownerAnswer = null;
      m.careTeamNote = null;
    }
    await writeFile(join(OUT, "medications", f), JSON.stringify(meds, null, 2));
  }

  for (const a of await readdir(join(SRC, "audio"))) {
    if (a.startsWith(`${slug}.`)) {
      await cp(join(SRC, "audio", a), join(OUT, "audio", a));
      audioCount++;
    }
  }
}
await writeFile(join(OUT, "app.json"), JSON.stringify({ requests: [] }, null, 2));
console.log(`Exported ${files.length} visit(s) and ${audioCount} audio file(s) to ${OUT}/`);
