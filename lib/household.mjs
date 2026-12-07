// Owner and trusted helpers. A fixture for now; becomes the owner's contacts
// once there are accounts. A household.json in the data folder wins over the
// fixture, so a dataset (the Pi's Sam demo, say) brings its own names.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { DATA_DIR } from "./datadir.mjs";

export async function getHousehold() {
  const own = await readFile(join(DATA_DIR, "household.json"), "utf8").catch(() => null);
  return JSON.parse(own ?? (await readFile("fixtures/household.json", "utf8")));
}

export async function getHelper(id) {
  const { helpers } = await getHousehold();
  return helpers.find((h) => h.id === id) ?? null;
}
