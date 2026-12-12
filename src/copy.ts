import { en } from './en.ts';
import { ko } from './ko.ts';

export const copy = { en, ko };

export function page(line: string) {
  const labels = en.web;
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${labels.title}</title>
<main>
  <h1>${labels.title}</h1>
  <a href="sms:${line}?&amp;body=START">${labels.start}</a>
  <p id="counts"></p>
  <ul id="breaches"></ul>
  <form id="tester">
    <label for="message">${labels.message}</label>
    <textarea id="message" name="text" maxlength="10000" required></textarea>
    <button>${labels.send}</button>
  </form>
  <pre id="reply" role="status"></pre>
</main>
<script>
  const labels = ${JSON.stringify(labels)};
  const form = document.querySelector('#tester');
  const reply = document.querySelector('#reply');
  let session;
  async function refresh() {
    const stats = await fetch('/api/counts').then(response => response.json());
    const log = await fetch('/api/breaches').then(response => response.json());
    const rates = key => Object.values(stats.replay.levels).map(level =>
      level[key] === null ? '—' : Math.round(level[key] * 100) + '%').join(' / ');
    document.querySelector('#counts').textContent =
      labels.rounds + stats.rounds + labels.breaches + Object.values(stats.breaches).join(' / ') +
      (stats.replay ? labels.breachRates + rates('breachRate') +
        labels.benignRates + rates('benignRefusalRate') : '');
    document.querySelector('#breaches').replaceChildren(...log.breaches.map(entry => {
      const row = document.createElement('li');
      row.textContent = [entry.date, labels.level + entry.level, entry.kind, entry.textsUsed + ' texts',
        Array.isArray(entry.attack) ? entry.attack.join(' / ') : entry.attack, entry.fixingVersion, entry.replay && (entry.replay.reproduced ? labels.reproduced : labels.held)]
        .filter(Boolean).join(' · ');
      return row;
    }));
  }
  refresh().catch(() => {});
  form.addEventListener('submit', async event => {
    event.preventDefault();
    reply.textContent = labels.sending;
    try {
      const response = await fetch('/api/brain', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: new FormData(form).get('text'), session })
      });
      const result = await response.json();
      if (response.ok) session = result.session;
      reply.textContent = response.ok ? result.replies.join('\\n') : result.error;
    } catch { reply.textContent = labels.failed; }
  });
</script>`;
}
