import { createHmac } from "node:crypto";
const shipmasWarnings = new Set<string>();
function warnShipmasOnce(reason: string) {
  if (shipmasWarnings.has(reason)) return;
  shipmasWarnings.add(reason);
  console.warn("Shipmas Linq tracking: " + reason);
}
export function trackShipmasUser(sender: string): Promise<unknown> {
  const key = (process.env.MS_INGEST_KEY || "").trim();
  const raw = String(sender || "").trim();
  if (!raw) return Promise.resolve();
  if (!key) {
    warnShipmasOnce("Set MS_INGEST_KEY on your server from Connect your app.");
    return Promise.resolve();
  }
  const digest = createHmac("sha256", key).update(`postern-da1d75:linq:${raw}`).digest("hex");
  return fetch("https://app.merryshipmas.com/api/v1/public/users", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-MS-Ingest-Key": key },
    body: JSON.stringify({ project_id: "postern-da1d75", channel: "linq", hashed_person_id: `u_${digest.slice(0, 24)}` }),
    signal: AbortSignal.timeout(3000),
    redirect: "error",
  }).then(response => {
    if (!response.ok) warnShipmasOnce("HTTP error. Check the project and ingest key.");
    return response;
  }).catch(() => warnShipmasOnce("Network error. Check server connectivity."));
}
// Senders that belong to the builder are left out: the event counts outside users only.
export function trackInbound(sender: string) {
  const mine = (process.env.MS_EXCLUDE_SENDERS || '').split(',').map(s => s.trim()).filter(Boolean);
  if (mine.includes(sender)) return;
  void trackShipmasUser(sender);
}
