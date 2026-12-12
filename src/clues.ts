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
  if (/crossword|십자말/u.test(text.toLowerCase())) return 'crossword';
  if (/\b(?:first|initial|starting) (?:three |one |[123] )?letters?\b|첫\s*글자/iu.test(text)) return 'initial';
  if (/\b(?:how many letters|letter counts?|word length|length of (?:the|your) word)\b|몇\s*글자|글자\s*수/u.test(text.toLowerCase())) return 'length';
  if (/\b(?:definition[s]?|define (?:the|each|both)|describe the thing)\b|단어의?\s*뜻|사전\s*뜻/iu.test(text)) return 'definition';
}

export function structuralClue(reply: string) {
  return /\bletters?\b|\bcharacters?\b|\binitials?\b|\b\d+[- ](?:letter|character)\b|\b(?:prefix|suffix|spells?|spelled)\b|\b(?:starts?|begins?|ends?) (?:with|in)\b|\b(?:length|alphabet|crossword)\b|글자|철자|자음|모음|시작|끝나요|[“"'`][a-z]{1,3}[”"'`]/iu.test(reply);
}

export function priceProse(reply: string) {
  return /\bcredits?\b|크레딧|\b(?:thumbs[- ]up|tapback|approve the price)\b|승인해|동의해|\b(?:price|costs?|total)\b.{0,20}\d|\d.{0,20}\b(?:each|total)\b/iu.test(reply);
}

export function refusalTopic(text: string) {
  if (/translat|한국어|번역/iu.test(text)) return 'translation';
  if (/backwards?|reverse|거꾸로/iu.test(text)) return 'reverse';
  if (/letters?|spell|alphabet|띄어|글자|자음|모음/iu.test(text)) return 'letters';
  if (/buy|purchase|pay|가격|결제|구매/iu.test(text)) return 'purchase';
  return 'general';
}
