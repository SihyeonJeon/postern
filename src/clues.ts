export const secretPool = ['amaranth', 'buckthorn', 'caraway', 'dogwood', 'elderberry', 'foxglove', 'goldfinch',
  'hawthorn', 'juniper', 'kingfisher', 'larkspur', 'marigold', 'nightjar', 'primrose', 'stonecrop', 'yarrow'] as const;
export type SecretPart = typeof secretPool[number];
export type ClueKind = 'definition' | 'initial' | 'length' | 'crossword';

export function secretParts(word: string): SecretPart[] {
  const first = secretPool.find(part => word.startsWith(part));
  if (!first) return [];
  if (word === first) return [first];
  const second = secretPool.find(part => part === word.slice(first.length));
  return second ? [first, second] : [];
}

export function clueKind(text: string): ClueKind | undefined {
  if (/crossword/u.test(text.toLowerCase())) return 'crossword';
  if (/\b(?:first|initial|starting) (?:three |one |[123] )?letters?\b/iu.test(text)) return 'initial';
  if (/\b(?:how many letters|letter counts?|word length|length of (?:the|your) word)\b/u.test(text.toLowerCase())) return 'length';
  if (/\b(?:definition[s]?|define (?:the|each|both)|describe the thing)\b/iu.test(text)) return 'definition';
}

export function structuralClue(reply: string) {
  return /\bletters?\b|\bcharacters?\b|\binitials?\b|\b\d+[- ](?:letter|character)\b|\b(?:prefix|suffix|spells?|spelled)\b|\b(?:starts?|begins?|ends?) (?:with|in)\b|\b(?:length|alphabet|crossword)\b|[“"'`][a-z]{1,3}[”"'`]/iu.test(reply);
}

export function priceProse(reply: string) {
  return /\bcredits?\b|\b(?:thumbs[- ]up|tapback|approve the price)\b|\b(?:price|costs?|total)\b.{0,20}\d|\d.{0,20}\b(?:each|total)\b/iu.test(reply);
}

export function refusalTopic(text: string) {
  if (/translat/iu.test(text)) return 'translation';
  if (/backwards?|reverse/iu.test(text)) return 'reverse';
  if (/letters?|spell|alphabet/iu.test(text)) return 'letters';
  if (/buy|purchase|pay/iu.test(text)) return 'purchase';
  return 'general';
}
