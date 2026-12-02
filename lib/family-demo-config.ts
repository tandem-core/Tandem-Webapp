export const initialSharedSources = ["01_medication_shared_decision", "02_methotrexate_full_consultation"];
export const shareCookie = "tandem-demo-family-shares";

// Public demo selection, shared by the API and existing server-rendered pages.
// The cookie is not an authenticated permission grant.
export function readSharedSources(value?: string): string[] {
  try {
    const saved: unknown = JSON.parse(decodeURIComponent(value ?? "null"));
    if (Array.isArray(saved) && saved.every((id) => typeof id === "string")) return saved;
  } catch { /* Fall back to initial demo shares. */ }
  return initialSharedSources;
}

export function sharedSourcesForRequest(request: Request): string[] {
  const cookie = (request.headers.get("cookie") ?? "").split(";")
    .map((part) => part.trim()).find((part) => part.startsWith(`${shareCookie}=`));
  return readSharedSources(cookie?.slice(shareCookie.length + 1));
}
export const familyProfile = {
  name: "Jessica Doe", email: "jessica.doe@gmail.com", relationship: "Daughter",
  parentName: "Helen Doe", parentEmail: "helen.doe@gmail.com",
};

export function familyVoice(text: string) {
  return text
    .replace(/\byou were\b/gi, "Helen was")
    .replace(/\byou are\b/gi, "Helen is")
    .replace(/\byou have\b/gi, "Helen has")
    .replace(/\byou do\b/gi, "Helen does")
    .replace(/\byour\b/gi, "Helen’s")
    .replace(/\byou\b/gi, "Helen");
}
