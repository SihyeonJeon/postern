import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { en, ko } from '../src/drop-copy.ts';
import { dropPage } from '../src/page.ts';

const strings = new Set(Object.values(en));
const counts = { kept: 0, opened: 0, locked: 0, expired: 0 };
const line = '+12025550100';
const pages = [dropPage(line, counts), ...[undefined, 'live' as const, 0].map(
  claim => dropPage(line, counts, 'ABCD', claim))];

for (const html of pages) {
  const labels = JSON.parse(html.match(/id="page-copy">([^<]+)<\/script>/)![1]);
  for (const key of ['failed', 'pending', 'dot', 'noReply']) strings.add(labels[key]);
  const markup = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '');
  for (const [, value] of markup.matchAll(/(?:alt|aria-label|placeholder|property="og:(?:title|description)" content)="([^"]+)"/g)) {
    strings.add(value);
  }
  for (const line of markup.replace(/<[^>]+>/g, '\n').split('\n')) {
    if (line.trim()) strings.add(line.trim().replaceAll('&#39;', "'").replaceAll('&amp;', '&'));
  }
}

// Exercise the same image marker renderer as the tester. The claim flag skips network startup.
const client = readFileSync(new URL('../public/page.js', import.meta.url), 'utf8');
const render = runInNewContext(client + '\ntesterReply', {
  document: { querySelector: () => ({ textContent: '{"claim":true}' }), createElement: () => ({}) }
});
for (const name of ['arrived', 'unwrapped', 'locked', 'opened']) {
  strings.add(render(`[[img:/img/${name}.jpg]]`).alt);
}

const dir = mkdtempSync(join(tmpdir(), 'postern-copy-'));
try {
  for (const language of ['en', 'ko'] as const) {
    const file = join(dir, language + '.txt');
    writeFileSync(file, (language === 'en' ? [...strings] : Object.values(ko)).join('\n'));
    const result = spawnSync('python3', ['-I', 'gate.py', language, file], {
      cwd: new URL('../../../gate/', import.meta.url), stdio: 'inherit'
    });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exitCode = 1;
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
