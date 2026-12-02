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
  const presentVerbs: Record<string, string> = {
    pick: "picks", take: "takes", start: "starts", need: "needs", feel: "feels",
    notice: "notices", develop: "develops", get: "gets", use: "uses", book: "books",
    stop: "stops", decide: "decides", choose: "chooses", return: "returns", call: "calls",
    experience: "experiences", want: "wants", prefer: "prefers", think: "thinks", agree: "agrees",
    plan: "plans", remember: "remembers", confirm: "confirms", collect: "collects", keep: "keeps",
    continue: "continues", finish: "finishes", bring: "brings", eat: "eats", drink: "drinks",
    go: "goes", watch: "watches", check: "checks", ask: "asks", try: "tries", carry: "carries",
    relax: "relaxes", receive: "receives", wait: "waits",
  };
  return text
    .replace(/\byou[’']re\b/gi, "Helen is")
    .replace(/\byou[’']ve\b/gi, "Helen has")
    .replace(/\byou[’']ll\b/gi, "Helen will")
    .replace(/\byou don[’']t\b/gi, "Helen does not")
    .replace(/\byou aren[’']t\b/gi, "Helen is not")
    .replace(/\byou weren[’']t\b/gi, "Helen was not")
    .replace(/\byou were\b/gi, "Helen was")
    .replace(/\byou are\b/gi, "Helen is")
    .replace(/\byou have\b/gi, "Helen has")
    .replace(/\byou do\b/gi, "Helen does")
    .replace(/\byou\s+([a-z]+)\b/gi, (match, verb: string) => presentVerbs[verb.toLowerCase()] ? `Helen ${presentVerbs[verb.toLowerCase()]}` : match)
    .replace(/\byour\b/gi, "Helen’s")
    .replace(/\byou\b/gi, "Helen")
    .replace(/\bHelen said Helen\b/g, "Helen said she")
    .replace(/\bHelen was asked whether Helen\b/g, "Helen was asked whether she");
}
