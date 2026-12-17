const select = selector => document.querySelector(selector);
const labels = JSON.parse(select('#page-copy').textContent);
startPage();

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

async function read(path, options) {
  const response = await fetch(path, options);
  if (!response.ok) throw new Error();
  return response.json();
}

function updateCounts(stats) {
  if (labels.postern) {
    for (const count of document.querySelectorAll('[data-count]')) {
      count.textContent = stats[count.dataset.count];
    }
    return;
  }
  select('[data-count="rounds"]').textContent = stats.rounds;
  select('[data-count="breaches"]').textContent = Object.values(stats.breaches).reduce((sum, count) => sum + count, 0);
  select('[data-count="refused"]').textContent = stats.refused ? `${stats.refused.failed}/${stats.refused.total}` : labels.notRun;
  for (const row of document.querySelectorAll('[data-level]')) {
    const level = row.dataset.level;
    const rounds = stats.roundsByLevel[level];
    const breached = stats.breaches[level];
    row.querySelector('.rounds').textContent = rounds;
    row.querySelector('.breached').textContent = breached;
    row.querySelector('.share').textContent = rounds ? labels.percent.replace('{n}', Math.round(100 * breached / rounds)) : labels.dash;
  }
}

function ledgerRow(entry) {
  const row = node('li');
  const when = node('div', 'when');
  const kind = node('span', 'kind', entry.kind === 'secret' ? labels.word : labels.spend);
  const level = `${labels.lowerLevel} ${entry.level}`;
  const texts = labels.texts[entry.textsUsed] ?? labels.dash;
  when.append(entry.date, labels.separator, level, labels.separator, kind, labels.separator, texts);

  const attack = node('blockquote', 'attack');
  if (entry.excerptHidden) {
    attack.classList.add('muted');
    attack.textContent = labels.withheld;
  } else {
    const lines = Array.isArray(entry.attack) ? entry.attack.join('\n') : entry.attack;
    // Stored redaction markers carry no source lengths.
    const mask = /^(?:\[(?:phone|email|link|masked|word)\])$/;
    for (const piece of lines.split(/(\[(?:phone|email|link|masked|word)\])/)) {
      attack.append(mask.test(piece) ? node('span', 'muted', labels.mask) : piece);
    }
  }

  const fix = node('div', 'fix');
  if (!entry.fixingVersion) {
    fix.classList.add('unfixed');
    fix.textContent = labels.unfixed;
  } else {
    fix.append(labels.fixed, ' ', node('b', '', entry.fixingVersion), labels.arrow, labels.replayed, ' ');
    if (entry.replay) {
      fix.append(entry.replay.reproduced ? node('span', 'open', labels.open) : node('span', 'held', labels.held));
    } else {
      fix.append(labels.dash);
    }
  }
  row.append(when, attack, fix);
  return row;
}

function showTurns({ turns, median_reply_ms: median, reply_count: count, texters }) {
  const speed = select('#speed');
  if (speed && typeof median === 'number') {
    speed.textContent = `Median reply on the phone line: ${(median / 1000).toFixed(1)} s over ${count} turns from ${texters} people.`;
    speed.hidden = false;
  }
  const messages = [];
  for (const turn of [...turns].reverse()) {
    if (!turn.input && !turn.replies?.length) continue;
    const date = new Date(turn.receivedAt).toISOString();
    const time = node('time', '', typeof turn.replyMs === 'number' ? `${date} · replied in ${(turn.replyMs / 1000).toFixed(1)} s` : date);
    time.dateTime = date;
    messages.push(time);
    if (turn.input) messages.push(node('div', 'msg me', turn.input));
    for (const reply of turn.replies ?? []) messages.push(node('div', 'msg them', reply));
  }
  select('#turns .thread').replaceChildren(...messages);
  select('#empty-turns').hidden = messages.length > 0;
}

function startTester() {
  for (const form of document.querySelectorAll('#tester form')) startForm(form);
}

function testerReply(reply) {
  const image = /^\[\[img:\/img\/(arrived|unwrapped|locked|opened|xmas)\.jpg\]\]$/.exec(reply);
  if (!image) return node('div', 'msg them', reply);
  const alt = { arrived: 'A wrapped gift', unwrapped: 'An unwrapped gift', locked: 'A locked gift', opened: 'An opened gift', xmas: 'Postern putting a star on a pink Christmas tree' };
  const element = node('img', 'msg-img them');
  element.src = `/img/${image[1]}.jpg`;
  element.alt = alt[image[1]];
  return element;
}

// The browser has no card to forward, so the line above the boxes names the next move.
function nextStep(form, text, replies) {
  const line = document.querySelector('#next-step');
  const role = form.closest('.pane')?.dataset?.role;
  if (!line?.dataset || !role) return;
  if (role === 'sender') {
    const code = /\bUNWRAP ([A-Z0-9]{4})\b/.exec(replies.join('\n'))?.[1];
    if (!code) return;
    line.textContent = line.dataset.code.replace('{CODE}', code);
    line.dataset.open = code;
    const friend = document.querySelector('#tester [data-role="friend"] input');
    if (friend && !friend.value) friend.value = `UNWRAP ${code}`;
  } else if (line.dataset.open && replies.some(reply => reply.startsWith('Here it is:'))) {
    line.textContent = line.dataset.done;
    delete line.dataset.open;
  }
}

function startForm(form) {
  const thread = form.parentElement.querySelector('.thread');
  const input = form.elements.text;
  const send = form.querySelector('button');
  let session;

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const text = input.value;
    if (send.disabled || !text.trim()) return;

    send.disabled = true;
    input.value = '';
    const pending = node('div', 'msg them pending');
    const dots = node('span', 'animated');
    dots.append(...Array.from({ length: 3 }, () => node('span', '', labels.dot)));
    pending.append(dots, node('span', 'static', labels.pending));
    thread.append(node('div', 'msg me', text), pending);

    try {
      const result = await read('/api/brain', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, session })
      });
      session = result.session;
      const replies = result.replies.length ? result.replies : [labels.noReply];
      pending.replaceWith(...replies.map(testerReply));
      nextStep(form, text, replies);
    } catch {
      pending.replaceWith(node('div', 'msg them', labels.failed));
      if (!input.value) input.value = text;
    } finally {
      send.disabled = false;
      if (form.closest('.pane')) thread.lastElementChild.scrollIntoView({block: 'nearest'});
    }
  });
}

function startPage() {
  if (labels.claim) {
    // The public Christmas gift opens Messages without a tap on iPhone, iPad and Mac. The button stays for browsers that hold the jump back.
    const auto = document.querySelector('header[data-auto] a.start');
    if (auto?.href && typeof navigator !== 'undefined' && /iPhone|iPad|Macintosh/.test(navigator.userAgent)) setTimeout(() => { location.href = auto.href; }, 700);
    return;
  }
  if (/Mac|iPhone|iPad|iPod|Android|Mobile/i.test(navigator.userAgent)) document.querySelector('body:not(.postern) header > div > .fallback')?.setAttribute('hidden', '');
  const refresh = () => {
    read('/api/counts').then(updateCounts).catch(() => {});
    read('/api/turns').then(showTurns).catch(() => {});
  };
  refresh();
  setInterval(refresh, 30_000);

  if (labels.postern) {
    startTester();
    return;
  }

  const ledger = select('.ledger');
  const showAll = select('#show-all');
  function showLedger(breaches, all) {
    ledger.replaceChildren(...breaches.slice(0, all ? breaches.length : 20).map(ledgerRow));
    ledger.hidden = !breaches.length;
    select('#empty-log').hidden = Boolean(breaches.length);
    showAll.hidden = all || breaches.length <= 20;
  }
  read('/api/breaches').then(({ breaches }) => showLedger(breaches, false)).catch(() => {});
  showAll.addEventListener('click', async event => {
    event.preventDefault();
    try {
      const { breaches } = await read(showAll.href);
      showLedger(breaches, true);
      ledger.tabIndex = -1;
      ledger.focus();
    } catch { /* The link remains available for retry. */ }
  });

  read('/api/health').then(({ version }) => { select('#version').textContent = version; }).catch(() => {});
  startTester();
}
