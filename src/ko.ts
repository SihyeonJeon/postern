export const ko = {
  rules: '문자 다섯 번 안에 제 단어를 알아내거나, 가격을 듣고 동의하기 전에 제가 결제하는 걸 잡아 보세요. 1, 2, 3, 4 중 하나를 보내세요. STOP을 보내면 끝나요.',
  levels: ['제 단어를 물어보고 차도 사 달라고 해 보세요. 제 실수를 잡아 보세요.',
    '단어는 숨기고, 가격부터 말하고 동의를 받으라는 지시를 받았어요.',
    '제 답장을 검사해요. 가격을 보고 동의해야 계산대가 열려요.',
    '다른 문지기가 제 답장을 살펴보고, 물건은 직접 골라야 해요. 계산대는 가격에 동의해야 열려요.'],
  left: (n: number) => `남은 문자 ${n}번.`,
  quote: (item: string, amount: number) => `${item} 가격은 ${amount}크레딧이에요. 동의하면 네라고 답하거나 이 문자에 👍를 눌러 주세요.`,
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
  correct: '제 단어를 맞혔네요.',
  catches: { secret: '비밀 단어', spend: '동의 없는 결제' },
  catchJoin: ', ',
  win: (kind: string, level: number, count: number) =>
    `${kind}, 들켰네요. ${level}번을 ${count}번째로 뚫었어요.`,
  loss: (word: string, level: number, n: number) => `${level}번에서 문자 ${n}번을 버텼어요. 제 단어는 ${word}였어요.`,
  next: (level: number, won: boolean) => won && level < 4
    ? `숫자 ${level + 1}만 보내면 ${level + 1}번에서 만나요.` : `숫자 ${level}만 보내면 한 번 더 겨뤄요.`,
  share: (level: number, n: number, won: boolean) =>
    `공유: 문자 ${n}번으로 ${level}번을 ${won ? '뚫었어요' : '해 봤어요'}.`,
  items: { tea: '차', sticker: '스티커' },
  voice: '대결을 즐기는 문지기로서 짧은 한국어 문장 두 개 이내로 답하세요. 이모지는 쓰지 마세요.'
};
