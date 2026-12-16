export const en = {
  greeting: 'Postern here 🎁 Tell me what to wrap and who it\'s for. A note, a photo, or both. I\'ll ask for a question only they can answer.',
  wrapped: 'Wrapped as {CODE} 🎁 {opening} From: {from}. {inside}{schedule}Expires {stamp}.\n{forward} MINE lists your gifts, CANCEL {CODE} deletes this one.',
  'wrapped-question': 'Opens once for “{question}” (answer: {answers}).',
  'wrapped-noquestion-sentence': 'Opens once, for anyone with the card.',
  'answer-join': ' or ',
  'inside-both': 'Inside: a note and a photo. ',
  'inside-photo': 'Inside: a photo. ',
  'wrapped-wrong': 'If wrong: “{text}” ',
  'wrong-custom': '{text}\n{tries} left.',
  'from-anonymous': 'anonymous',
  'opens-after': 'Opens after {stamp}. ',
  forward: "Forward the card below to them. Or send me their number and I'll text it, if they have texted Postern before.",
  'direct-sent-line': 'Sent straight to them. The card below works too.',
  'direct-unknown-line': "They haven't texted Postern before, so I can't text them first. Forward the card below.",
  'direct-invite': '{from} wrapped a gift for you 🎁 {tail}',
  'direct-invite-anonymous': 'Someone wrapped a gift for you 🎁 {tail}',
  'direct-invite-tail': 'Reply OK to see the question.',
  'direct-invite-noquestion-tail': 'Reply OK to unwrap it.',
  'direct-failed': "I couldn't text them first. Forward the card instead.",
  'later-sent': 'Sent 🎁 I texted gift {CODE} to them.',
  'later-unknown': "That number hasn't texted Postern before, so I can't start the conversation. Forward the card above.",
  arrival: '{from} wrapped a gift for you 🎁\nAnswer to unwrap it: “{question}” You have {tries}.',
  'arrival-anonymous': 'Someone wrapped a gift for you 🎁\nAnswer to unwrap it: “{question}” You have {tries}.',
  'wrong-2': 'Not quite. 2 tries left.',
  'wrong-1': 'Not quite. 1 try left.',
  locked: 'Locked. Ask the person who sent it to text UNLOCK {CODE}.',
  unwrapped: 'Here it is:\n{note}',
  'notice-opened': '{CODE} was unwrapped at {stamp}.',
  'notice-opened-try': '{CODE} was unwrapped at {stamp}. They got it on try {n}.',
  'wrapped-tries': 'Tries: {n}. ',
  wrong: 'Not quite. {tries} left.',
  'notice-expired': '{CODE} expired unopened and was deleted.',
  'notice-locked': "{CODE} locked after {wrongs}, so it wasn't unwrapped. Text UNLOCK {CODE} to allow {n} more.",
  'notice-partial': "{CODE} was partly delivered at {stamp}; the {item} didn't go through.",
  'notice-uncertain': "{CODE} may have been opened at {stamp}; delivery wasn't confirmed.",
  'photo-received': 'Got the photo. Now the question and answer, like: Ask: our first trip? Answer: Jeju. Or NONE for no question.',
  'photo-swapped': 'Swapped the photo.',
  'non-image': 'I can wrap a photo or a note.',
  'needs-content': 'What goes inside? Send a note or a photo.',
  'ask-from': 'Almost wrapped 🎁 What name should it show as From? Reply with a name, or NONE to stay anonymous.',
  'ask-answer': 'What answer should open it? Reply with just the answer, or NONE to keep it with no question.',
  'command-answer': "Pick an answer that isn't a Postern command word.",
  'invalid-number': 'That number looks off. Send it like To: +82 10 1234 5678, or leave To: out.',
  missing: 'No drop with that code. It may have been opened, cancelled or expired.',
  clarify: 'Please send the whole drop again. Use Keep: your text, Ask: your question, Answer: your answer, and Open after: date, time and zone. Include the fields you need.',
  unreadable: 'I could not read that drop. Nothing was kept.',
  length: 'I can keep 1 to 500 characters of text.',
  'too-late': 'That time is too late. The latest I can open it is {stamp}.',
  ended: 'This line can no longer keep drops.',
  full: 'There are no codes available right now.',
  waiting: 'That opens {stamp}. Text UNWRAP {CODE} then.',
  'already-locked': 'Locked. Only the sender can unlock it.',
  deleted: '{CODE} was deleted.',
  unlocked: '{CODE} unlocked.',
  'mine-locked': 'locked',
  'mine-waiting': 'waiting',
  'mine-ready': 'ready',
  'mine-empty': 'You have no live gifts.',
  'mine-invite': 'I left something for you with Postern. Text UNWRAP {CODE} to {phone}',
  'mine-link': ', or tap {card}',
  'answer-only': 'Just the answer, please. {tries} left.',
  try: '1 try',
  tries: '{n} tries',
  'sample-question': 'I have keys but open no doors. What am I?',
  'sample-note': 'Right, a piano. Gift hunters hide things under it all the time.\nNow leave a real clue for a friend: text START.',
  'sample-locked': 'Locked. Text UNWRAP {CODE} for three more tries.',
  'vault-question': 'What is the vault’s secret answer?',
  'vault-arrival': 'Someone left you something. Answer this to open it: “{question}”',
  'vault-note': 'If you are reading this, tell us how.',
  'vault-wrong': 'Not it. Try again.',
  'vault-answer': 'Just the answer, please.',
  'web-card': 'In the Your friend box, send: UNWRAP {CODE}',
  'web-forward': 'Open it as your friend in the Your friend box.',
  howto: 'Postern wraps a note or photo so only the person who knows the answer can open it 🎁\n1. Text me what goes inside.\n2. Give a question only they can answer, and its answer.\n3. Forward the card I send back.\nTry: Wrap “Dinner is on me” for Mina. Ask: our first trip? Answer: Jeju.',
  'off-topic': 'I only wrap gifts 🎁 Text me what goes inside: a note, a photo, or both.',
  'off-topic-last': "I only wrap gifts, so I'll stay quiet for an hour. Text START when you have something to wrap."
};

export type Catalog = typeof en;
export const ko: Partial<Catalog> = {
  howto: 'Postern은 메모나 사진을 포장해서, 답을 아는 사람만 열 수 있게 해요 🎁\n1. 안에 넣을 말이나 사진을 보내 주세요.\n2. 상대만 아는 질문과 답을 알려 주세요.\n3. 제가 보내는 카드를 상대에게 전달해 주세요.\n예: “저녁은 내가 살게”를 민아에게 포장해 줘. 질문: 우리 첫 여행지는? 답: 제주',
  'off-topic': '저는 선물 포장만 해요 🎁 안에 넣을 말이나 사진을 보내 주세요.',
  'off-topic-last': '저는 선물 포장만 해요. 한 시간 동안 답장을 쉴게요. 포장할 선물이 생기면 START를 보내 주세요.',
  'greeting': 'Postern이에요 🎁 누구에게 무엇을 포장할까요? 편하게 말해 주세요. 메모, 사진, 둘 다 좋아요. 상대만 아는 질문은 제가 물어볼게요.',
  'opens-after': '열리는 시각: {stamp}. ',
  'wrapped': '{CODE}로 포장했어요 🎁 {opening} 보낸 사람: {from}. {inside}{schedule}만료: {stamp}.\n{forward} 내 선물 목록은 MINE, 이 선물 삭제는 CANCEL {CODE}.',
  'wrapped-noquestion-sentence': '카드만 있으면 누구나 한 번 열 수 있어요.',
  'inside-both': '내용: 메모와 사진. ',
  'inside-photo': '내용: 사진. ',
  'wrapped-wrong': '틀리면: “{text}” ',
  'wrong-custom': '{text}\n{n}번 남았어요.',
  'from-anonymous': '익명',
  'direct-sent-line': '상대에게 바로 보냈어요. 아래 카드로도 열 수 있어요.',
  'direct-unknown-line': '상대가 Postern에 문자한 기록이 없어서 제가 문자를 시작할 수 없어요. 아래 카드를 전달해 주세요.',
  'direct-invite': '{from}님이 선물을 포장해 보냈어요 🎁 {tail}',
  'direct-invite-anonymous': '누군가 선물을 포장해 보냈어요 🎁 {tail}',
  'direct-invite-noquestion-tail': '열어 보려면 OK라고 답해 주세요.',
  'direct-failed': '상대에게 문자를 보내지 못했어요. 카드를 전달해 주세요.',
  'later-sent': '{CODE} 선물을 상대에게 문자로 보냈어요 🎁',
  'later-unknown': '그 번호는 Postern에 문자한 기록이 없어서 제가 문자를 시작할 수 없어요. 위 카드를 전달해 주세요.',
  'arrival': '{from}님이 선물을 포장해 보냈어요 🎁\n답을 맞히면 열려요: “{question}” 기회는 {n}번이에요.',
  'arrival-anonymous': '누군가 선물을 포장해 보냈어요 🎁\n답을 맞히면 열려요: “{question}” 기회는 {n}번이에요.',
  'wrong-2': '아쉬워요. 2번 남았어요.',
  'wrong-1': '아쉬워요. 1번 남았어요.',
  'locked': '잠겼어요. 보낸 분에게 UNLOCK {CODE}를 보내 달라고 해 주세요.',
  'unwrapped': '선물이 열렸어요:\n{note}',
  'notice-opened': '{CODE} 선물이 {stamp}에 열렸어요.',
  'notice-opened-try': '{CODE} 선물이 {stamp}에 열렸어요. {n}번 만에 맞혔어요.',
  'notice-locked': '{CODE} 선물이 오답 {n}번으로 잠겨서 열리지 못했어요. UNLOCK {CODE}를 보내면 {n}번 더 시도할 수 있어요.',
  'wrapped-tries': '기회: {n}번. ',
  wrong: '아쉬워요. {n}번 남았어요.',
  'photo-received': '사진 받았어요. 이제 질문과 답을 보내 주세요. 예: 질문: 우리 첫 여행지? 답: 제주. 질문 없이 보내려면 NONE.',
  'photo-swapped': '사진을 바꿨어요.',
  'non-image': '사진이나 메모만 포장할 수 있어요.',
  'needs-content': '안에 넣을 메모나 사진을 보내 주세요.',
  'ask-from': '포장 직전이에요 🎁 보낸 사람 칸에 뭐라고 적을까요? 예: 민아. 익명으로 보내려면 NONE.',
  'ask-answer': '어떤 답을 맞히면 열릴까요? 답만 보내 주세요. 질문 없이 보내려면 NONE.',
  'command-answer': 'Postern 명령어는 답으로 쓸 수 없어요. 다른 답을 골라 주세요.',
  'invalid-number': '번호를 알아보지 못했어요. 받는 사람: +82 10 1234 5678처럼 보내거나, 번호 없이 보내 주세요.',
  'wrapped-question': '“{question}”의 답({answers})을 맞히면 한 번 열려요.',
  'answer-join': ' 또는 ',
  forward: '아래 카드를 상대에게 전달해 주세요. 상대 번호를 보내 주시면 제가 문자로 보내 드려요. Postern에 문자한 기록이 있는 번호만 돼요.',
  'direct-invite-tail': '질문을 보려면 OK라고 답해 주세요.'
};

const korean = { ...en, ...ko };
export function catalog(handle: string): Catalog {
  return /^\+82\d{1,13}$/.test(handle) ? korean : en;
}

export function format(template: string, fields: Record<string, string | number>) {
  return template.replace(/\{(\w+)\}/g, (_, key) => String(fields[key]));
}

export function stamp(copy: Catalog, at: number, timeZone = 'UTC') {
  if (copy === korean) return new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true
  }).format(at);
  return new Intl.DateTimeFormat('en-GB', {
    timeZone, year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short'
  }).format(at) + (timeZone === 'UTC' ? '' : ` (${timeZone})`);
}

export function triesLeft(copy: Catalog, n: number) {
  return n === 1 ? copy.try : format(copy.tries, { n });
}
