// Derived descriptions reflect the owner's answer. Saved transcript/recap text
// and quoted dosing statements remain untouched.
export function describeMedicationNames(text, medications) {
  let description = text ?? "";
  const confirmed = medications.filter((med) => med.ownerAnswer?.answer === "yes");
  for (const med of confirmed) {
    const name = med.ownerAnswer.name ?? med.suggestion?.name;
    if (!name) continue;
    let replaced = false;
    for (const spelling of med.spellings ?? [med.heardAs]) {
      for (const [before, after] of [
        [`the one that sounded like '${spelling}'`, `you identified as ${name}`],
        [`the one that sounded like “${spelling}”`, `you identified as ${name}`],
        [`medicine that sounded like '${spelling}'`, `medicine you identified as ${name}`],
        [`medicine that sounded like “${spelling}”`, `medicine you identified as ${name}`],
      ]) {
        if (description.includes(before)) { description = description.split(before).join(after); replaced = true; }
      }
    }
    if (!replaced) description += ` You identified the medicine heard as “${med.heardAs}” as ${name}.`;
  }
  const unresolved = medications.some((med) => !["clear", "general"].includes(med.nameState) && med.ownerAnswer?.answer !== "yes");
  if (confirmed.length && !unresolved) {
    description = description.replace(/Tandem could not verify the medicine[’']s name\.?/g, "")
      .replace(/Confirm the medicine[’']s name with your care team\.?/g, "");
  }
  return description.replace(/\s{2,}/g, " ").trim();
}
