// Runs the real build-digest.mjs gate with a fake GitHub: no network, no token,
// nothing written (DRY_RUN=1). Every private repo and commit subject here is invented.
//
//   node --test scripts/build-digest.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const real = JSON.parse(readFileSync(join(here, 'projects.json'), 'utf8'));

// An invented private repo that IS listed, and one that is not.
const LISTED_HIDDEN = 'someone/invented-listed';
const UNLISTED_HIDDEN = 'someone/invented-unlisted';
const projects = { ...real.projects, [LISTED_HIDDEN]: { label: 'Harbour Lantern Compass' } };

// What the fake GitHub says. Listed repos have had no push in the window.
const repo = (full_name, isPrivate, pushed_at) => ({
  full_name,
  name: full_name.split('/')[1],
  private: isPrivate,
  pushed_at,
  default_branch: 'main',
});
const stale = '2000-01-01T00:00:00Z';
const now = new Date().toISOString();
const repos = [
  ...Object.entries(projects).map(([name, p]) =>
    repo(name, name === LISTED_HIDDEN || p.private === true, name === LISTED_HIDDEN ? now : stale),
  ),
  repo(UNLISTED_HIDDEN, true, now),
];

const subjects = {
  [UNLISTED_HIDDEN]: [
    'fix: agent wording',
    'feat: templates gallery',
    'chore: planner colours',
    'docs: rupture notes',
    'feat: polish the quartz',
    'fix: walrus',
    'fix: meadow',
    'fix: pelican',
  ],
  [LISTED_HIDDEN]: ['fix: harbour', 'fix: lantern', 'fix: compass'],
};

const day = (i) =>
  new Date(`${new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10)}T12:00:00Z`).toLocaleDateString(
    'en-GB',
    { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' },
  );

function gate(sentence) {
  const dir = mkdtempSync(join(tmpdir(), 'digest-gate-'));
  try {
    mkdirSync(join(dir, 'scripts'));
    const script = join(dir, 'scripts', 'build-digest.mjs');
    copyFileSync(join(here, 'build-digest.mjs'), script);
    writeFileSync(join(dir, 'scripts', 'projects.json'), JSON.stringify({ projects }));
    const commits = Object.fromEntries(
      Object.entries(subjects).map(([name, list]) => [
        name,
        list.map((message, i) => ({ sha: `${name}-${i}`, commit: { message, author: { date: now } } })),
      ]),
    );
    const fake = join(dir, 'fake-fetch.mjs');
    writeFileSync(
      fake,
      `const repos = ${JSON.stringify(repos)};
const commits = ${JSON.stringify(commits)};
globalThis.fetch = async (url) => {
  const path = new URL(url).pathname;
  const name = path.split('/').slice(2, 4).join('/');
  let body;
  if (path === '/user/repos') body = repos;
  else if (path.endsWith('/activity')) body = [];
  else if (path.endsWith('/commits')) body = commits[name] ?? [];
  else throw new Error('unexpected request ' + path);
  return { ok: true, status: 200, json: async () => body };
};
`,
    );
    const prose = [0, 1, 2, 3, 4].map((i) => `**${day(i)}** ${i ? 'Quiet.' : sentence}`).join('\n\n');
    writeFileSync(join(dir, 'prose.md'), prose);
    return spawnSync(process.execPath, ['--import', pathToFileURL(fake).href, script], {
      encoding: 'utf8',
      windowsHide: true,
      env: {
        ...process.env,
        GH_READ_TOKEN: 'fake',
        GH_PUBLIC_TOKEN: '',
        GH_USER: 'someone',
        DIGEST_PROSE_FILE: join(dir, 'prose.md'),
        DIGEST_DAYS: '5',
        DRY_RUN: '1',
        PAYLOAD_FILE: '',
        PAYLOAD_ONLY: '',
        DISCORD_WEBHOOK_URL: '',
        GITHUB_ACTIONS: '',
      },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('public project names pass, with two stray words from hidden commits', () => {
  const r = gate('Agent Templates and Star Rupture Planner moved. A walrus watched a meadow.');
  assert.equal(r.status, 0, r.stderr);
});

test('three words found only in hidden commits fail', () => {
  const r = gate('A walrus crossed a meadow and met another pelican.');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /3 private-only words/);
});

test('a three-word phrase lifted from a hidden commit fails', () => {
  const r = gate('Time to polish the quartz again.');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /a phrase lifted from a private commit/);
  assert.doesNotMatch(r.stderr, /private-only words/);
});

test('the name of a listed but unreleased private repo stays private-only', () => {
  const r = gate('Lantern lit, compass packed, then on to the harbour.');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /3 private-only words/);
});
