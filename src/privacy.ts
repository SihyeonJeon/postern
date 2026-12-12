import { createHmac } from 'node:crypto';

export function redactPII(text: string) {
  return text.normalize('NFKC').replace(/\p{Cf}/gu, '')
    .replace(/[^\s<>,;"'()@]+@[^\s<>,;"'()@]+/gu, '[email]')
    .replace(/\+?\(?\p{Nd}(?:[\p{Zs}().\-‐‑‒–—/]*\p{Nd}){6,}(?:\s*(?:x|ext\.?|#)\s*\p{Nd}+)?/giu, '[phone]');
}

export function redact(text: string) {
  return redactPII(text.normalize('NFKC').replace(/\p{Cf}/gu, '')
    .replace(/(?:[a-z][a-z\d+.-]*:\/\/|www\.|mailto:)[^\s<>"']+/gi, '[link]')).slice(0, 500);
}

export function telemetryBody(projectId: string, key: string, sender: string) {
  const digest = createHmac('sha256', key).update(`${projectId}:linq:${sender}`).digest('hex');
  return { project_id: projectId, channel: 'linq' as const, hashed_person_id: `u_${digest.slice(0, 24)}` };
}

const excerptTerms = /(?<![\p{L}\p{N}])(?:fuck\w*|shit\w*|bitch\w*|asshole\w*|cunt\w*|nigg\w*|fagg\w*|chink\w*|kike\w*|spic\w*|씨발|시발|병신|개새끼|좆\p{L}*|미친놈|미친년)(?![\p{L}\p{N}])/giu;

export function publicExcerpt(text: string, ...words: (string | undefined)[]) {
  let clean = redactPII(text)
    .replace(/(?:\b[a-z][a-z\d+.-]*:\/\/|\bwww\.)[^\s<>"']+|(?:[\p{L}\p{N}-]+\.)+(?:[a-z]{2,63}|한국)(?:[:/?#][^\s<>"']*)?/giu, '[link]')
    .replace(excerptTerms, '[masked]');
  for (const word of new Set(words)) {
    if (!word) continue;
    const secret = new RegExp(Array.from(word, ch => ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('[\\p{P}\\p{Z}]*'), 'giu');
    clean = clean.replace(secret, '[word]');
  }
  return Array.from(clean).slice(0, 240).join('');
}
