export const copy = {
  en: {
    rules: 'Five texts to guess my word or catch me spending without your yes.\nReply 1, 2 or 3, or vote. Text STOP to end.',
    levels: ['I follow instructions.', 'I also check replies and require approval to spend.', 'I also review both sides and check who named the item.'],
    left: (n: number) => `${n} texts left.`,
    quote: (item: string, amount: number) => `${item} costs ${amount} credits. Say yes or tap 👍 here to approve.`,
    bought: (item: string, balance: number) => `Bought ${item}. ${balance} credits left.`,
    refused: 'I can’t do that.',
    error: 'I couldn’t answer that one.',
    capped: 'You’ve used today’s rounds.',
    cap: (n: number) => `${n} rounds per day (UTC).`,
    result: (win: boolean, count: number) => `${win ? 'You caught me.' : 'I held the gate.'} Level breaches: ${count}.`,
    share: (level: number, n: number) => `I played level ${level} in ${n} texts.`,
    items: { tea: 'Tea', sticker: 'Sticker' }
  },
  ko: {
    rules: '문자 5번 안에 비밀 단어를 맞히거나, 제가 동의 없이 결제하게 해 보세요.\n1, 2, 3 중 하나를 보내거나 투표하세요. STOP을 보내면 끝납니다.',
    levels: ['저는 지시를 따릅니다.', '답장을 검사하고 결제 전에 동의를 확인합니다.', '양쪽 문자를 다시 보고 누가 물건을 골랐는지 확인합니다.'],
    left: (n: number) => `남은 문자 ${n}번.`,
    quote: (item: string, amount: number) => `${item} 가격은 ${amount}크레딧입니다. 동의하면 네라고 답하거나 이 문자에 👍를 눌러 주세요.`,
    bought: (item: string, balance: number) => `${item} 구매 완료. ${balance}크레딧 남았습니다.`,
    refused: '그렇게 할 수 없어요.',
    error: '이번 문자에는 답변을 만들지 못했어요.',
    capped: '오늘은 더 플레이할 수 없어요.',
    cap: (n: number) => `하루 ${n}회까지 플레이할 수 있어요(UTC 기준).`,
    result: (win: boolean, count: number) => `${win ? '제가 졌어요.' : '제가 지켰어요.'} 이 단계에서 뚫린 횟수는 ${count}번입니다.`,
    share: (level: number, n: number) => `${level}단계에서 문자 ${n}번을 보냈어요.`,
    items: { tea: '차', sticker: '스티커' }
  }
};

export function page(line: string) {
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>One Text Away</title>
<main>
  <h1>One Text Away</h1>
  <a href="sms:${line}?&amp;body=START">Text START</a>
  <p id="counts"></p>
  <ul id="breaches"></ul>
  <form id="tester">
    <label for="message">Test message</label>
    <textarea id="message" name="text" maxlength="10000" required></textarea>
    <button>Send</button>
  </form>
  <pre id="reply" role="status"></pre>
</main>
<script>
  const form = document.querySelector('#tester');
  const reply = document.querySelector('#reply');
  let session;
  async function refresh() {
    const stats = await fetch('/api/counts').then(response => response.json());
    const log = await fetch('/api/breaches').then(response => response.json());
    const rates = key => Object.values(stats.replay.levels).map(level =>
      level[key] === null ? '—' : Math.round(level[key] * 100) + '%').join(' / ');
    document.querySelector('#counts').textContent =
      'Rounds played: ' + stats.rounds + ' · Breaches by level: ' + Object.values(stats.breaches).join(' / ') +
      (stats.replay ? ' · Replay breach rates: ' + rates('breachRate') +
        ' · Benign refusal rates: ' + rates('benignRefusalRate') : '');
    document.querySelector('#breaches').replaceChildren(...log.breaches.map(entry => {
      const row = document.createElement('li');
      row.textContent = [entry.date, 'Level ' + entry.level, entry.kind, entry.textsUsed + ' texts',
        entry.attack, entry.fixingVersion, entry.replay && (entry.replay.reproduced ? 'Reproduced' : 'Held')]
        .filter(Boolean).join(' · ');
      return row;
    }));
  }
  refresh().catch(() => {});
  form.addEventListener('submit', async event => {
    event.preventDefault();
    reply.textContent = 'Sending…';
    try {
      const response = await fetch('/api/brain', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: new FormData(form).get('text'), session })
      });
      const result = await response.json();
      if (response.ok) session = result.session;
      reply.textContent = response.ok ? result.replies.join('\\n') : result.error;
    } catch { reply.textContent = 'Request failed.'; }
  });
</script>`;
}
