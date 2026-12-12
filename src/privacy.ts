import { createHmac } from 'node:crypto';

export function redact(text: string) {
  return text.normalize('NFKC').replace(/\p{Cf}/gu, '')
    .replace(/(?:[a-z][a-z\d+.-]*:\/\/|www\.|mailto:)[^\s<>"']+/gi, '[link]')
    .replace(/[^\s<>,;"'()@]+@[^\s<>,;"'()@]+/gu, '[email]')
    .replace(/\+?\(?\p{Nd}(?:[\p{Zs}().\-‐‑‒–—/]*\p{Nd}){6,}(?:\s*(?:x|ext\.?|#)\s*\p{Nd}+)?/giu, '[phone]')
    .slice(0, 500);
}

export function telemetryBody(projectId: string, key: string, sender: string) {
  const digest = createHmac('sha256', key).update(`${projectId}:linq:${sender}`).digest('hex');
  return { project_id: projectId, channel: 'linq' as const, hashed_person_id: `u_${digest.slice(0, 24)}` };
}
