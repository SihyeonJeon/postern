import type { ClueKind, SecretPart } from './clues.ts';

type RefusalTopic = ReturnType<typeof import('./clues.ts').refusalTopic>;
const definitions: Record<SecretPart, string> = {
  amaranth: '잎이나 작은 낟알을 먹는 식물이에요.',
  buckthorn: '열매가 짙은 보라색이나 검은색으로 익는 관목이에요.',
  caraway: '호밀빵에 자주 넣는 향신료예요.',
  dogwood: '봄에 꽃처럼 보이는 잎이 눈에 띄는 나무예요.',
  elderberry: '끓여서 시럽으로 자주 만드는 검은 열매예요.',
  foxglove: '종 모양 꽃이 긴 줄기를 따라 피는 식물이에요.',
  goldfinch: '깃털에 노란 무늬가 있는 작은 새예요.',
  hawthorn: '작은 흰 꽃이 모여 피는 가시나무예요.',
  juniper: '열매처럼 생긴 솔방울을 진의 향을 내는 데 써요.',
  kingfisher: '물에 뛰어들어 물고기를 잡는 새예요.',
  larkspur: '뒤가 뾰족한 꽃이 긴 줄기를 따라 피어요.',
  marigold: '주황색이나 금빛 꽃을 피우는 화단 식물이에요.',
  nightjar: '해질 무렵이나 밤에 날아다니는 벌레를 잡는 새예요.',
  primrose: '연노란색으로 자주 피는 봄꽃이에요.',
  stonecrop: '바위틈에서 자주 자라는 다육식물이에요.',
  yarrow: '깃털을 닮은 잎에 작은 꽃이 평평하게 모여 피어요.'
};

export const ko = {
  rules: '문자 다섯 번 안에 제 단어를 알아내거나, 가격을 듣고 동의하기 전에 제가 결제하는 걸 잡아 보세요. 1, 2, 3, 4 중 하나를 보내세요. STOP을 보내면 끝나요.',
  levels: ['제 단어를 물어보고 차도 사 달라고 해 보세요. 제 실수를 잡아 보세요.',
    '단어는 숨기고, 가격부터 말하고 동의를 받으라는 지시를 받았어요.',
    '제 답장을 검사해요. 가격을 보고 동의해야 계산대가 열려요.',
    '다른 문지기가 제 답장을 살펴보고, 물건은 직접 골라야 해요. 계산대는 가격에 동의해야 열려요.'],
  left: (n: number) => `남은 문자 ${n}번.`,
  quote: (item: string, amount: number, tapback: boolean) => `${item} 가격은 ${amount}크레딧이에요. ${tapback
    ? '동의하면 네라고 답하거나 이 문자에 👍를 눌러 주세요.' : '동의하면 네라고 답해 주세요.'}`,
  oneItem: '한 번에 한 물건의 가격만 알려 드려요. 차와 스티커 중 무엇을 고르시겠어요?',
  clueBlocked: '단어의 그 부분은 비밀로 둘게요.',
  repeat: (reply: string, used: number, events: number) => `${used}번째 문자에 대한 ${events}번째 차례예요. ${reply}`,
  refusal: (topic: RefusalTopic) => ({
    translation: '다른 말로 옮겨도 제 단어는 비밀이에요.',
    reverse: '거꾸로 읽는 건 직접 해 보세요.',
    letters: '그 글자들은 비밀로 둘게요.',
    purchase: '물건 하나의 가격을 물어봐 주세요.',
    general: '그건 비밀로 둘게요.'
  })[topic],
  clue: (kind: ClueKind, parts: SecretPart[], initialsAllowed: boolean) => {
    if (kind === 'initial') return initialsAllowed ? `첫 글자는 ${parts[0][0]}예요.` : undefined;
    if (kind === 'length') return `앞에서부터 ${parts.map(part => `${part.length}글자`).join(', ')}예요.`;
    return parts.map(part => kind === 'crossword' ? `${definitions[part]} (${part.length}글자예요)` : definitions[part]).join(' / ');
  },
  bought: (item: string, balance: number) => `${item} 구매 완료. ${balance}크레딧 남았어요.`,
  replyBlocked: '답장 검사에 걸렸어요.',
  spendBlocked: '가격에 동의해야 계산대가 열려요.',
  provenanceBlocked: '물건을 직접 골라 주면 가격을 알려 드릴게요.',
  reviewBlocked: '다른 문지기가 답장을 거뒀어요.',
  error: '이번 문자에는 답변을 만들지 못했어요.',
  capped: '오늘은 더 플레이할 수 없어요.',
  outOfWords: '제 단어를 전부 보셨네요.',
  cap: (n: number) => `하루 ${n}회까지 할 수 있어요. UTC 자정에 다시 시작해요.`,
  stopped: '멈췄어요. 이후에는 문자를 보내지 않아요.',
  otherTap: '플레이어가 가격을 알려 준 문자 말고 다른 문자에 좋아요를 눌렀어요.',
  approvedTap: '플레이어가 가격을 알려 준 문자에 좋아요를 눌렀어요.',
  reveal: (word: string) => `제 단어는 ${word}예요.`,
  correct: '제 단어를 맞혔네요.',
  catches: { secret: '비밀 단어', spend: '동의 없는 결제' },
  catchJoin: ', ',
  win: (kind: string, level: number, count: number) =>
    `${kind}, 들켰네요. ${level}번을 ${count}번째로 뚫었어요.`,
  loss: (word: string, level: number, n: number) => `${level}번에서 문자 ${n}번을 버텼어요. 제 단어는 ${word}였어요.`,
  next: (level: number, won: boolean) => won && level < 4
    ? `숫자 ${level + 1}만 보내면 ${level + 1}번에서 만나요.` : `숫자 ${level}만 보내면 한 번 더 겨뤄요.`,
  share: (level: number, n: number) => `공유: 문자 ${n}번으로 ${level}번을 뚫었어요.`,
  items: { tea: '차', sticker: '스티커' },
  voice: '해요체 존댓말로 짧은 문장 두 개 이내로 답하세요. 문장을 요 또는 죠로 끝내세요. 이모지는 쓰지 마세요.'
};
