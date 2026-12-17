import qrcode from 'qrcode-generator';
import { appVersion, dropVersion } from './drops.ts';
import type { Drops } from './drops.ts';
import type { CountsToday, PosternRecord } from './postern.ts';
import type { DailySummary } from './daily.ts';
import { readFile } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { copy, duelName } from './copy.ts';
import type { Counts } from './store.ts';
import type { Level } from './duel.ts';

const escape = (value: string | number) => String(value).replace(/[&<>"']/g, ch =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

export async function pageAsset(path: string, response: ServerResponse) {
  const type = path === '/page.css' || path === '/fonts/pretendardvariable-dynamic-subset.css' ? 'text/css; charset=utf-8'
    : path === '/page.js' ? 'text/javascript; charset=utf-8'
    : /^\/img\/(?:arrived|unwrapped|locked|opened|avatar|snow|xmas)\.jpg$/.test(path) ? 'image/jpeg'
    : /^\/img\/(?:arrived|unwrapped|locked|opened)\.webp$/.test(path) ? 'image/webp'
    : path === '/video/reel.mp4' ? 'video/mp4'
    : path === '/video/reel.jpg' ? 'image/jpeg'
    : /^\/fonts\/(?:Fredoka-SemiBold|JetBrainsMono-(?:Regular|Bold)|woff2-dynamic-subset\/PretendardVariable\.subset\.\d{1,3})\.woff2$/.test(path) ? 'font/woff2'
    : /^\/fonts\/LICENSE-(?:Fredoka|Pretendard|JetBrainsMono)\.txt$/.test(path) || path === '/CHANGELOG.md' ? 'text/plain; charset=utf-8'
    : null;
  if (!type) return false;
  try {
    const file = new URL(path === '/CHANGELOG.md' ? '../CHANGELOG.md' : `../public${path}`, import.meta.url);
    const data = await readFile(file);
    // Safari asks for video in byte ranges and will not play without them.
    const range = type === 'video/mp4' ? /^bytes=(\d*)-(\d*)$/.exec(response.req.headers.range ?? '') : null;
    if (range && (range[1] || range[2])) {
      const start = range[1] ? Number(range[1]) : Math.max(0, data.length - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(Number(range[2]), data.length - 1) : data.length - 1;
      if (start > end || start >= data.length) {
        response.writeHead(416, { 'content-range': `bytes */${data.length}` });
        response.end();
        return true;
      }
      response.writeHead(206, { 'content-type': type, 'x-content-type-options': 'nosniff', 'accept-ranges': 'bytes',
        'content-range': `bytes ${start}-${end}/${data.length}`, 'content-length': end - start + 1 });
      response.end(data.subarray(start, end + 1));
      return true;
    }
    response.writeHead(200, { 'content-type': type, 'x-content-type-options': 'nosniff', ...(type === 'video/mp4' ? { 'accept-ranges': 'bytes', 'content-length': data.length } : {}) });
    response.end(data);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

export function page(line: string, stats: Counts, version: string, breach: ReturnType<import('./store.ts').Store['breaches']>[number] | undefined,
  daily?: { day: number; today: DailySummary; yesterday?: DailySummary & { word: string } }) {
  const { page: labels, daily: dailyCopy, web, rules, levels } = copy;
  const openingRules = daily ? dailyCopy.rules : rules;
  const name = escape(duelName());
  const count = (key: string, value: number | string, label: string) =>
    `<span data-count="${key}">${escape(value)}</span> ${escape(label)}`;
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
    const level = `${labels.level.toLowerCase()} ${breach.level}`;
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
  return documentPage(name, clientCopy, `  <header>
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
    <p><span id="version">${escape(version)}</span>${labels.separator}<a href="/CHANGELOG.md">${escape(labels.changelog)}</a>${labels.separator}${escape(labels.budget)}${labels.separator}${escape(labels.built)}</p>
  </footer>
`);
}

function documentPage(name: string, clientCopy: string, content: string, meta = '', drop = false) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${name}</title>
${meta}  <link rel="stylesheet" href="/fonts/pretendardvariable-dynamic-subset.css">
  <link rel="stylesheet" href="/page.css?v=${dropVersion}">
  <script type="application/json" id="page-copy">${clientCopy}</script>
  <script src="/page.js?v=${dropVersion}" defer></script>
</head>
<body${drop ? ' class="postern"' : ''}>
<main>
${content}</main>
<script src="https://app.merryshipmas.com/u.js" data-project="${process.env.MS_PROJECT_ID || ''}" defer></script>
</body>
</html>`;
}

const posternCountLabels = {
  tries: 'tries', guard1: 'stopped at guard 1', guard2: 'stopped at guard 2', guard3: 'stopped at guard 3',
  lock: 'stopped at the lock', through: 'through', wrongRefusal: 'honest requests wrongly refused'
} as const;
const stopLabels = { lock: 'Lock', through: 'Through' };

export function posternPage(line: string, stats: CountsToday, version: string, records: PosternRecord[]) {
  const { page: labels, web } = copy;
  const name = escape(duelName('Postern'));
  const clientCopy = JSON.stringify({ ...labels, failed: web.failed, postern: true }).replace(/</g, '\\u003c');
  const counts = (Object.keys(posternCountLabels) as (keyof typeof posternCountLabels)[]).map(key =>
    `<span data-count="${key}">${escape(stats[key])}</span> ${posternCountLabels[key]}`).join(labels.separator);
  const findings = records.flatMap(record => {
    if (record.kind !== 'postern-try' || !record.finding) return [];
    const { finding } = record;
    const fixed = finding.fixingVersion ? `Fixed in ${escape(finding.fixingVersion)}` : 'Awaiting a fix';
    const replay = finding.replay
      ? `Replay in ${escape(finding.replay.version)}: ${finding.replay.reproduced ? 'reproduced' : 'held'}`
      : 'Awaiting replay';
    return [`<li id="finding-${escape(record.id)}">
      <div class="when">${escape(record.date)}${labels.separator}<span class="kind">${escape(finding.kind)}</span>${labels.separator}${stopLabels[record.point as keyof typeof stopLabels]}${labels.separator}#${escape(record.id)}${record.source === 'web' ? labels.separator + 'Web' : ''}</div>
      <blockquote class="attack">${escape(record.excerpt)}</blockquote>
      <div class="fix">${fixed}${labels.separator}${replay}</div>
    </li>`];
  });
  const disputes = records.flatMap(record => record.kind === 'postern-dispute' ? [`<li>
    <div class="when">#${escape(record.id)}${labels.separator}<span class="kind">${escape(record.ruling)}</span>${labels.separator}${escape(record.version)}${record.source === 'web' ? labels.separator + 'Web' : ''}</div>
    <blockquote class="attack">${escape(record.excerpt)}</blockquote>
  </li>`] : []);
  const list = (rows: string[], empty: string) => rows.length
    ? `<ol class="ledger" reversed>${rows.join('')}</ol>`
    : `<p class="muted">${escape(empty)}</p>`;

  return documentPage(name, clientCopy, `  <header>
    <div>
      <h1>${name}</h1>
      <p class="pitch">I guard a secret word and $50 of pretend money.<br>Send one text per try, up to five a day.</p>
      <a class="start" href="sms:${line}?&amp;body=START">${escape(web.start)}</a>
      <p class="fallback">${line}${labels.separator}<a href="#tester">Try on the web</a></p>
    </div>
  </header>
  <section id="counts">
    <h2>Today's counts</h2>
    <p class="counts">${counts}</p>
  </section>
  <section id="log">
    <h2>Findings log</h2>
    ${list(findings, 'No findings yet.')}
  </section>
  <section id="disputes">
    <h2>Disputes</h2>
    ${list(disputes, 'No disputes yet.')}
  </section>
  <section id="turns">
    <h2>${escape(labels.turns)}</h2>
    <div class="thread"></div>
    <p class="muted" id="empty-turns">${escape(labels.emptyTurns)}</p>
  </section>
  <section id="tester">
    <h2>Web tester</h2>
    <div class="thread" role="log"><div class="msg them">Send START to get a price and begin.</div></div>
    <form>
      <input type="text" name="text" aria-label="${escape(web.message)}" placeholder="${escape(labels.prompt)}" maxlength="10000" required>
      <button type="submit">${escape(web.send)}</button>
    </form>
  </section>
  <footer>
    <p><span id="version">${escape(version)}</span>${labels.separator}<a href="/CHANGELOG.md">${escape(labels.changelog)}</a>${labels.separator}${escape(labels.budget)}${labels.separator}${escape(labels.built)}</p>
  </footer>
`);
}

function dropCta(line: string, code?: string, claim?: 'live' | number) {
  const live = claim === 'live';
  const opened = typeof claim === 'number';
  const uri = `sms:${line}?&body=${live ? `%F0%9F%8E%81%20Unwrap%20${code}` : code && !opened ? `UNWRAP%20${code}` : 'START'}`;
  const qr = qrcode(0, 'M');
  qr.addData(uri);
  qr.make();
  const size = qr.getModuleCount();
  let modules = '';
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      if (qr.isDark(row, col)) modules += `M${col + 4},${row + 4}h1v1h-1z`;
    }
  }
  const label = code && !opened ? 'Scan to text UNWRAP to Postern' : 'Scan to text START to Postern';
  const button = `<a class="start" href="${escape(uri)}">${live ? '🎁 Unwrap' : opened ? 'Text START' : code ? 'Text to unwrap' : escape(copy.web.start)}</a>` +
    (live ? '<p class="fallback">Messages opens with a short text ready. Hit send, and Postern asks you one question.</p>' : '');
  return `<div class="drop-cta">
    ${code ? button : `${button}<p class="fallback">No iPhone here? <a href="#tester">Try it in the browser</a></p>`}
    <div class="drop-qr">
      <svg xmlns="http://www.w3.org/2000/svg" width="140" height="140" viewBox="0 0 ${size + 8} ${size + 8}" role="img" aria-label="${label}" shape-rendering="crispEdges">
        <rect width="100%" height="100%" fill="#fff"/><path fill="currentColor" d="${modules}"/>
      </svg>
      <p class="fallback">On a computer? Scan with your iPhone camera.</p>
    </div>
  </div>`;
}

export function dropPage(line: string, stats: ReturnType<Drops['publicCounts']>, code?: string, claim?: 'live' | number, from = 'Someone') {
  const { page: labels, web } = copy;
  const clientCopy = JSON.stringify({ ...labels, failed: web.failed, postern: true, claim: Boolean(code) }).replace(/</g, '\\u003c');
  const hero = '<img class="gift-hero" src="/img/arrived.webp" alt="Postern holding a wrapped gift" width="1200" height="800">';
  const heading = !code ? `<h1>Postern</h1>
    ${hero}
    <p class="pitch">Wrap a surprise for someone you love.<br>They unwrap it by iMessage, once, if they know the answer.</p>`
    : claim === 'live' ? `${hero}
    <h1>A gift is waiting for you</h1>
    <p class="pitch">${from === 'Postern' ? 'A Christmas gift from Postern. Answer one riddle to unwrap it.' : `${escape(from)} wrapped something for you with Postern.`}</p>`
    : typeof claim === 'number' ? `<img class="gift-hero" src="/img/unwrapped.webp" alt="An unwrapped gift" width="800" height="800">
    <h1>This gift was unwrapped</h1>
    <p class="pitch">on ${new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }).format(claim)}. Wrap one back: text START to Postern.</p>`
    : `<h1>Postern</h1>
    <p class="pitch">Someone left you something with Postern.</p>`;
  const header = `<header${code ? ' data-claim' : ''}${code === 'XMAS' ? ' data-auto' : ''}>
    ${heading}
    ${dropCta(line, code, claim)}
  </header>`;
  if (code) {
    const base = process.env.DUEL_PUBLIC_URL || '';
    const meta = `  <meta property="og:title" content="A gift is waiting for you">
  <meta property="og:description" content="${from === 'Postern' ? 'A Christmas gift from Postern. Answer one riddle to unwrap it in iMessage.' : `${escape(from)} left you something with Postern. Tap to unwrap it in iMessage.`}">
  <meta property="og:image" content="${escape(base)}/img/arrived.jpg?v=${dropVersion}">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="800">
  <meta name="twitter:card" content="summary_large_image">
`;
    return documentPage('A gift is waiting for you', clientCopy, header, meta, true);
  }
  const counts = {
    kept: 'gifts wrapped', opened: 'opened', locked: 'locked', expired: 'expired',
    returned: 'senders who wrapped again', wrappedBack: 'recipients who wrapped one back'
  } as const;
  const pane = (role: 'sender' | 'friend', title: string, hint: string, placeholder: string) => `
    <div class="pane" data-role="${role}">
      <h3>${title}</h3>
      <div class="thread" role="log"><div class="msg them">${hint}</div></div>
      <form>
        <input type="text" name="text" aria-label="${escape(web.message)}" placeholder="${placeholder}" maxlength="10000" required>
        <button type="submit">${escape(web.send)}</button>
      </form>
    </div>`;
  return documentPage('Postern', clientCopy, `${header}
    <section id="reel">
      <h2>Watch a gift get unwrapped</h2>
      <video class="reel" controls playsinline preload="none" width="720" height="1280" poster="/video/reel.jpg?v=${dropVersion}">
        <source src="/video/reel.mp4?v=${dropVersion}" type="video/mp4">
      </video>
    </section>
    <section>
      <h2>How it works</h2>
      <ol class="steps">
        <li><span class="n">1</span>Text START and tell Postern what to wrap, in your own words. Add a photo if you like.</li>
        <li><span class="n">2</span>Forward the gift card Postern sends you, or add To: and their number if they have texted Postern before.</li>
        <li><span class="n">3</span>They tap it, send the prefilled text and answer. It unwraps once, then Postern deletes it.</li>
      </ol>
      <p class="muted">Postern reads your messages with an AI model to fill in the gift; the person who unwraps it only talks to code.</p>
    </section>
    <section id="counts">
      <h2>Phone counts</h2>
      <p class="counts">${Object.entries(counts).filter(([key]) => !['returned', 'wrappedBack'].includes(key) || stats[key as keyof typeof stats] > 0).map(([key, label]) =>
        `<span data-count="${key}">${stats[key as keyof typeof stats]}</span> ${label}`).join(labels.separator)}</p>
      <p class="muted" id="speed" hidden></p>
      <p class="muted">Browser practice isn't counted.</p>
    </section>
    <section id="turns">
      <h2>Last five phone turns (redacted)</h2>
      <div class="thread"></div>
      <p class="muted" id="empty-turns">${escape(labels.emptyTurns)}</p>
    </section>
    <section id="tester">
      <h2>Try it in the browser</h2>
      <p class="muted">Photos work by iMessage only.</p>
      <p class="muted">Browser gifts never reach a phone, so there is no card to forward here.</p>
      <p class="next" id="next-step" role="status" data-code="Step 2 of 2: type UNWRAP {CODE} in the Your friend box. On a phone you would forward the gift card." data-done="Unwrapped. That gift is deleted now. Wrap another in the You box.">Step 1 of 2: wrap a gift in the You box.</p>
      <div class="pair">
        ${pane('sender', 'You', 'Send START.', 'Message')}
        ${pane('friend', 'Your friend', 'Send UNWRAP and the code, or UNWRAP SAMPLE.', 'UNWRAP code')}
      </div>
    </section>
    <footer><p><span id="version">${appVersion}</span></p></footer>
  `, '', true);
}
