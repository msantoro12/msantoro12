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
  else if (path === '/users/someone') body = { id: 4242, login: 'someone' };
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

// --- coverage, extra token and held-back subjects ------------------------------

const ORG_NOREPLY = '4242+someone@users.noreply.github.com';
const today = now.slice(0, 10);

// A fake GitHub that honours the author filter, the branch and the token.
// commits: repo -> [{ ref, author: 'someone' | email | 'upstream', message, date }]
function payload({ projects: named, list, commits = {}, activity = {}, readable, userId = 4242, orgToken = '', prose }) {
  const dir = mkdtempSync(join(tmpdir(), 'digest-payload-'));
  try {
    mkdirSync(join(dir, 'scripts'));
    const script = join(dir, 'scripts', 'build-digest.mjs');
    copyFileSync(join(here, 'build-digest.mjs'), script);
    writeFileSync(join(dir, 'scripts', 'projects.json'), JSON.stringify({ projects: named }));
    const fake = join(dir, 'fake-fetch.mjs');
    writeFileSync(
      fake,
      `const list = ${JSON.stringify(list)};
const commits = ${JSON.stringify(commits)};
const activity = ${JSON.stringify(activity)};
const readable = ${JSON.stringify(readable ?? {})};
const reply = (status, body) => ({ ok: status === 200, status, json: async () => body, text: async () => 'no' });
globalThis.fetch = async (url, init) => {
  const u = new URL(url);
  const token = init.headers.Authorization.slice(7);
  const name = u.pathname.split('/').slice(2, 4).join('/');
  console.error('REQ ' + token + ' ' + u.pathname + u.search);
  if (u.pathname === '/user/repos') return reply(200, list);
  if (u.pathname === '/users/someone') return reply(200, { id: ${JSON.stringify(userId)}, login: 'someone' });
  if (readable[name] && !readable[name].includes(token)) return reply(404);
  if (u.pathname.endsWith('/activity'))
    return reply(200, (activity[name] ?? []).map((b) => ({ actor: { login: 'someone' }, timestamp: ${JSON.stringify(now)}, ref: 'refs/heads/' + b })));
  if (u.pathname.endsWith('/commits')) {
    const all = (commits[name] ?? []).filter((c) => c.ref === u.searchParams.get('sha') && c.author === u.searchParams.get('author'));
    const page = Number(u.searchParams.get('page'));
    return reply(200, all.slice((page - 1) * 100, page * 100).map((c) => ({ sha: c.sha ?? c.message, commit: { message: c.message, author: { date: c.date ?? ${JSON.stringify(now)} } } })));
  }
  if (list.length && u.pathname.startsWith('/repos/')) return reply(200, { full_name: name, name: name.split('/')[1], private: true, pushed_at: ${JSON.stringify(now)}, default_branch: 'main' });
  return reply(404);
};
`,
    );
    if (prose) writeFileSync(join(dir, 'prose.md'), prose);
    const r = spawnSync(process.execPath, ['--import', pathToFileURL(fake).href, script], {
      encoding: 'utf8',
      windowsHide: true,
      env: {
        ...process.env,
        DRY_RUN: '1',
        DISCORD_WEBHOOK_URL: '',
        GH_READ_TOKEN: 'read',
        GH_PUBLIC_TOKEN: '',
        GH_ORG_TOKEN: orgToken,
        GH_USER: 'someone',
        DIGEST_DAYS: '5',
        PAYLOAD_ONLY: prose ? '' : '1',
        PAYLOAD_FILE: '',
        DIGEST_PROSE_FILE: prose ? join(dir, 'prose.md') : '',
        GITHUB_ACTIONS: '',
      },
    });
    const requests = r.stderr.split('\n').filter((l) => l.startsWith('REQ '));
    const lines = r.stdout.split('\n').filter((l) => /^ {2}(PUBLIC|PRIVATE)/.test(l));
    return { ...r, requests, lines };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const OPEN = 'someone/invented-open';
const openRepo = [repo(OPEN, false, now)];
const mine = (message, extra = {}) => ({ ref: 'main', author: 'someone', message, ...extra });

test('commits under either identity are found once each, and nobody else\'s', () => {
  const r = payload({
    projects: {},
    list: openRepo,
    commits: {
      [OPEN]: [
        mine('feat: by login'),
        mine('feat: by address', { author: ORG_NOREPLY }),
        mine('feat: both', { sha: 'x' }),
        mine('feat: both', { sha: 'x', author: ORG_NOREPLY }),
        mine('feat: from upstream', { author: 'upstream' }),
      ],
    },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.lines.sort(), [
    '  PUBLIC invented-open: feat: both',
    '  PUBLIC invented-open: feat: by address',
    '  PUBLIC invented-open: feat: by login',
  ]);
});

test('more than one page of commits is read', () => {
  const r = payload({
    projects: {},
    list: openRepo,
    commits: { [OPEN]: Array.from({ length: 130 }, (_, i) => mine(`feat: item ${i}`)) },
  });
  assert.equal(r.lines.length, 130, r.stderr);
});

test('an unreadable user id fails the run', () => {
  const r = payload({ projects: {}, list: openRepo, userId: null });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /User id not readable/);
  assert.equal(r.lines.length, 0);
});

test('backup branches are skipped before the branch limit', () => {
  const branches = [...Array.from({ length: 20 }, (_, i) => `backup/b${i}`), 'topic'];
  const r = payload({
    projects: {},
    list: openRepo,
    activity: { [OPEN]: branches },
    commits: { [OPEN]: [mine('feat: on topic', { ref: 'topic' })] },
  });
  assert.deepEqual(r.lines, ['  PUBLIC invented-open: feat: on topic'], r.stderr);
  assert.ok(!r.requests.some((l) => l.includes('sha=backup')));
});

const ORG_REPO = 'someorg/invented-org';
const orgCase = (orgToken) =>
  payload({
    projects: { [ORG_REPO]: { label: 'Invented Org', released: true } },
    list: openRepo,
    readable: { [ORG_REPO]: ['org'] },
    commits: { [ORG_REPO]: [mine('feat: org work')] },
    orgToken,
  });

test('the org token reads only a named repo the main token cannot', () => {
  const r = orgCase('org');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.lines, ['  PUBLIC Invented Org: feat: org work']);
  const used = r.requests.filter((l) => l.startsWith('REQ org '));
  assert.ok(used.length && used.every((l) => l.includes(`/repos/${ORG_REPO}`)), used.join('\n'));
});

test('without the org token an unreadable named repo still fails the run', () => {
  const r = orgCase('');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /Repos not readable/);
});

const DEV = 'someone/invented-dev';
const dev = (fields, messages, extra = {}) =>
  payload({
    projects: { [DEV]: { label: 'Invented Dev', released: true, ...fields } },
    list: [repo(DEV, true, now)],
    commits: { [DEV]: messages.map((m) => (typeof m === 'string' ? mine(m) : m)) },
    ...extra,
  });

const SENSITIVE = [
  'fix(rules): tighten', 'chore: security pass', 'feat: one rule', 'feat: admin page', 'fix: impersonation',
  'fix: sign-in flow', 'fix: signin flow', 'fix: Sign In flow', 'fix: login screen', 'fix: auth check',
  'feat: authorisation', 'fix: OAuth dance', 'fix: token refresh', 'chore: rotate secrets', 'fix: permission',
  'fix: credentials', 'fix: apiKey load', 'fix: keys', 'chore: IAM roles', 'fix: App Check', 'fix: AppCheck',
  'fix: HMAC compare', 'fix: bypassed gate', 'fix: leaky handle', 'fix: vulnerability', 'fix: exploitable path',
  'fix: CVE note', 'feat: billing', 'feat: pricing table', 'chore: add testers', 'fix: PII in log',
  'feat: emails', 'fix: Firestore query', 'feat: schema', 'chore: migrations',
  'fix: unauthenticated call', 'fix: unauthorized page', 'fix: reauth loop', 'fix: APIKey load', 'fix: JWTToken expiry',
  'fix: IAMRole grant',
];
const HARMLESS = ['feat: keyboard shortcuts', 'docs: author notes', 'docs: authored guide', 'feat: monkey sprite', 'fix: design index'];

test('an in-development project holds back sensitive subjects and says so', () => {
  const r = dev({ inDevelopment: true }, [...SENSITIVE, ...HARMLESS]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.lines.sort(), HARMLESS.map((m) => `  PUBLIC Invented Dev (in development): ${m}`).sort());
  assert.match(r.stdout, new RegExp(`Held back ${SENSITIVE.length} commit subjects`));
  assert.match(r.stdout, /IN DEVELOPMENT:/);
  for (const m of SENSITIVE) assert.ok(!r.stdout.includes(m), m);
});

test('a released project without the fields is unfiltered and unchanged', () => {
  for (const fields of [{}, { inDevelopment: false }]) {
    const r = dev(fields, ['fix: token refresh']);
    assert.deepEqual(r.lines, ['  PUBLIC Invented Dev: fix: token refresh']);
    assert.doesNotMatch(r.stdout, /IN DEVELOPMENT:|Held back/);
  }
});

test('"from" holds back earlier commits, and a bad date holds back all', () => {
  const yesterday = new Date(Date.now() - 86_400_000).toISOString();
  const messages = [mine('feat: newer'), mine('feat: older', { date: yesterday })];
  const r = dev({ from: today }, messages);
  assert.deepEqual(r.lines, ['  PUBLIC Invented Dev: feat: newer'], r.stderr);
  assert.match(r.stdout, /Held back 1 commit/);
  for (const from of ['soon', '2026-02-30', '', null, 20260101]) {
    const bad = dev({ from }, messages);
    assert.deepEqual(bad.lines, [], `from=${from}`);
    assert.match(bad.stdout, /Held back 2 commit/);
  }
});

test('held-back subjects are part of the private corpus for the gate', () => {
  const prose = [0, 1, 2, 3, 4].map((i) => `**${day(i)}** ${i ? 'Quiet.' : 'A walrus crossed a meadow and met a pelican.'}`);
  const r = dev({ inDevelopment: true }, ['fix(auth): walrus meadow pelican'], { prose: prose.join('\n\n') });
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /private/);
});

test('a mistyped field holds back the whole repo', () => {
  for (const fields of [{ indevelopment: true }, { form: '2027-01-01' }]) {
    const r = dev(fields, ['feat: plain']);
    assert.deepEqual(r.lines, [], r.stderr);
    assert.match(r.stdout, /Unknown field/);
    assert.match(r.stdout, /Held back 1 commit/);
  }
});

test('the two fields do nothing on a public repo', () => {
  const r = payload({
    projects: { [OPEN]: { label: 'Invented Open', released: true, inDevelopment: true, from: 'soon' } },
    list: openRepo,
    commits: { [OPEN]: [mine('fix: token refresh')] },
  });
  assert.deepEqual(r.lines, ['  PUBLIC Invented Open: fix: token refresh'], r.stderr);
});
