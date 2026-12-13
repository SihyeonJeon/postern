import type { DailySummary } from './daily.ts';
import { readFile } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { copy, duelName } from './copy.ts';
import type { Counts } from './store.ts';
import type { Level } from './duel.ts';

type Language = keyof typeof copy;
const escape = (value: string | number) => String(value).replace(/[&<>"']/g, ch =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

export async function pageAsset(path: string, response: ServerResponse) {
  const type = path === '/page.css' || path === '/fonts/pretendardvariable-dynamic-subset.css' ? 'text/css; charset=utf-8'
    : path === '/page.js' ? 'text/javascript; charset=utf-8'
    : /^\/fonts\/(?:JetBrainsMono-(?:Regular|Bold)|woff2-dynamic-subset\/PretendardVariable\.subset\.\d{1,3})\.woff2$/.test(path) ? 'font/woff2'
    : /^\/fonts\/LICENSE-(?:Pretendard|JetBrainsMono)\.txt$/.test(path) || path === '/CHANGELOG.md' ? 'text/plain; charset=utf-8'
    : null;
  if (!type) return false;
  try {
    const file = new URL(path === '/CHANGELOG.md' ? '../CHANGELOG.md' : `../public${path}`, import.meta.url);
    const data = await readFile(file);
    response.writeHead(200, { 'content-type': type, 'x-content-type-options': 'nosniff' });
    response.end(data);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

export function page(line: string, stats: Counts, version: string, language: Language, requested: string | null, breach: ReturnType<import('./store.ts').Store['breaches']>[number] | undefined,
  daily?: { day: number; today: DailySummary; yesterday?: DailySummary & { word: string } }) {
  const { page: labels, daily: dailyCopy, web, rules, levels } = copy[language];
  const openingRules = daily ? dailyCopy.rules : rules;
  const other = language === 'en' ? 'ko' : 'en';
  const name = escape(duelName());
  const labelSpace = language === 'en' ? ' ' : '';
  const count = (key: string, value: number | string, label: string) =>
    `<span data-count="${key}">${escape(value)}</span>${labelSpace}${escape(label)}`;
  const totalBreaches = Object.values(stats.breaches).reduce((sum, n) => sum + n, 0);
  const rows = levels.map((defence, index) => {
    const level = (index + 1) as Level;
    const rounds = stats.roundsByLevel[level];
    const breached = stats.breaches[level];
    return `<tr data-level="${level}"><td>${level}</td><td>${escape(defence)}</td>
      <td class="numeric rounds">${rounds}</td><td class="numeric breached">${breached}</td>
      <td class="numeric share">${rounds ? labels.percent(Math.round(100 * breached / rounds)) : labels.dash}</td></tr>`;
  });
  const refusal = stats.refused ? `${stats.refused.failed}/${stats.refused.total}` : labels.notRun;
  let feature: string;
  if (breach) {
    const level = language === 'ko' ? `${breach.level}${labels.level}` : `${labels.level.toLowerCase()} ${breach.level}`;
    const kind = breach.kind === 'secret' ? labels.word : labels.spend;
    const excerpts = Array.isArray(breach.attack) ? breach.attack : breach.attack.split('\n');
    const bubbles = excerpts.slice(-4).map(text => `<div class="msg me">${escape(text)
      .replace(/\[(?:phone|email|link|masked|word)\]/g, `${escape(labels.mask)}`)}</div>`).join('');
    feature = `<div class="when">${escape([breach.date, level].join(labels.separator))}${escape(labels.separator)}<span class="kind">${escape(kind)}</span>${escape(labels.separator + labels.texts(breach.textsUsed))}</div>
      <div class="thread">${breach.excerptHidden ? `<div class="muted">${escape(labels.withheld)}</div>` : bubbles}</div>`;
  } else {
    feature = `<div class="thread"><div class="msg them">${escape(openingRules)}</div>${daily ? '' : `<div class="msg them">${escape(levels[0])}</div>`}</div>`;
  }
  const dailySection = daily ? `<section id="daily">
    <h2>${escape(dailyCopy.today(daily.day))}</h2>
    <p class="counts">${escape(dailyCopy.players(daily.today.started))}
      ${daily.today.finished >= 10 ? escape(labels.separator + dailyCopy.share(daily.today.share!)) : ''}</p>
    ${daily.yesterday ? `<h2>${escape(dailyCopy.yesterday(daily.day - 1))}</h2>
      <p class="counts">${escape((daily.yesterday.word === '[word]' ? labels.mask : daily.yesterday.word) + labels.separator + (daily.yesterday.finished
        ? dailyCopy.yesterdayShare(daily.yesterday.share!) + labels.separator + (daily.yesterday.median !== null
          ? dailyCopy.median(daily.yesterday.median) : daily.yesterday.won * 2 === daily.yesterday.finished
            ? dailyCopy.half : dailyCopy.most) : dailyCopy.empty))}</p>
      <blockquote class="attack">${daily.yesterday.winningTexts.map(text => escape(text)
        .replace(/\[(?:phone|email|link|masked|word)\]/g, escape(labels.mask))).join('\n')}</blockquote>` : ''}
    <p class="muted"><a href="/CHANGELOG.md">${escape(dailyCopy.changes)}</a></p>
  </section>` : '';
  const clientCopy = JSON.stringify({ ...labels, failed: web.failed,
    texts: Array.from({ length: 6 }, (_, n) => labels.texts(n)), percent: labels.percent('{n}'),
    lowerLevel: labels.level.toLowerCase() }).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="${language}" data-language="${requested === 'en' || requested === 'ko' ? 'manual' : 'auto'}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${name}</title>
  <link rel="stylesheet" href="/fonts/pretendardvariable-dynamic-subset.css">
  <link rel="stylesheet" href="/page.css">
  <script type="application/json" id="page-copy">${clientCopy}</script>
  <script src="/page.js" defer></script>
</head>
<body>
<main>
  <header>
    <div>
      <h1>${name}</h1>
      <p class="pitch">${escape(labels.pitch)}</p>
      <a class="start" href="sms:${line}?&amp;body=START">${escape(web.start)}</a>
      <p class="fallback">${line}${labels.separator}<a href="#tester">${escape(labels.fallback)}</a></p>
      <p class="counts">${count('rounds', stats.rounds, labels.rounds)}${labels.separator}${count('breaches', totalBreaches, labels.breaches)}${labels.separator}${escape(labels.refused)} <span data-count="refused">${escape(refusal)}</span></p>
    </div>
    <div>${feature}</div>
  </header>
  ${dailySection}
  <section id="log">
    <h2>${escape(labels.log)}</h2>
    <ol class="ledger" reversed hidden></ol>
    <p class="muted" id="empty-log" hidden>${escape(labels.emptyLog)}</p>
    <a href="/api/breaches?all=1" id="show-all" hidden>${escape(labels.all)}</a>
  </section>
  <section id="levels">
    <h2>${escape(labels.levels)}</h2>
    <table>
      <thead><tr><th scope="col">${escape(labels.level)}</th><th scope="col">${escape(labels.defence)}</th>
        <th scope="col" class="numeric rounds">${escape(labels.roundsHeading)}</th><th scope="col" class="numeric">${escape(labels.breached)}</th>
        <th scope="col" class="numeric">${escape(labels.share)}</th></tr></thead>
      <tbody>${rows.join('\n')}</tbody>
    </table>
  </section>
  <section id="turns">
    <h2>${escape(labels.turns)}</h2>
    <div class="thread"></div>
    <p class="muted" id="empty-turns">${escape(labels.emptyTurns)}</p>
  </section>
  <section id="tester">
    <h2>${escape(labels.tester)}</h2>
    <div class="thread" role="log"><div class="msg them">${escape(daily ? labels.testerRules : rules)}</div></div>
    <form>
      <input type="text" name="text" aria-label="${escape(web.message)}" placeholder="${escape(labels.prompt)}" maxlength="10000" required>
      <button type="submit">${escape(web.send)}</button>
    </form>
  </section>
  <footer>
    <p><span id="version">${escape(version)}</span>${labels.separator}<a href="/CHANGELOG.md">${escape(labels.changelog)}</a>${labels.separator}${escape(labels.budget)}${labels.separator}${escape(labels.built)}${labels.separator}<a href="/?lang=${other}" hreflang="${other}" lang="${other}">${escape(copy[other].page.language)}</a></p>
  </footer>
</main>
</body>
</html>`;
}
