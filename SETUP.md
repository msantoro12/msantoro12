# "What I'm working on" — the auto-updating digest

A model writes a five-day digest, one short paragraph per day, daily, from real commit
activity. It covers **every repo the token can see**: public repos by name, private repos as
anonymous counts — except private repos explicitly marked as released products, which are
reported by name (see [Released private projects](#released-private-projects)).
`scripts/projects.json` gives public repos friendlier names and holds that opt-in.

## How it works

The run is split into three steps, each its own trust boundary:

1. **`PAYLOAD_FILE=<path> node scripts/build-digest.mjs`** — a GitHub Action, holding
   read-only GitHub tokens, gathers commit activity and writes a payload: the prompt
   instructions plus data that is already split (public commit subjects, private repos as
   counts and a conventional-commit type histogram only). It exits without writing anything
   else.
2. **A Claude cloud routine** reads that payload from the public `digest-input` branch and
   writes one paragraph per day to `digest-prose.md`, force-pushed to `claude/digest-prose`.
3. **`DIGEST_PROSE_FILE=<path> node scripts/build-digest.mjs`** — a GitHub Action re-gathers
   the same activity, runs the sanitation gate against it (including a canary check against
   the private commit corpus and a check that every day label is present), and only then
   rewrites `README.md` and `digest.json`, and optionally posts to Discord.

The key property: **the agent writing the words is given no token for the private
repositories.** Its only GitHub access is whatever Claude's GitHub integration grants the
routine — so confirm that integration is scoped to this repository alone. If it is, even a
routine that ignored its own prompt could not go and read a private commit. Before this
split, "write only from the payload" was purely a line in a prompt.

| | What the routine receives |
|---|---|
| **Public** repo | its name and commit subjects — it writes specifically about them |
| **Private** repo, marked `"released": true` | treated exactly like a public repo: its label and commit subjects |
| **Private** repo, any other | a commit **count** and a type histogram, with no name. Nothing else. |

A sanitation gate runs over the routine's output as a second layer, back inside the GitHub
Action that holds the token. It is openly partial: it catches **mechanical** leaks — version
numbers, issue refs, emails, URLs, credential shapes, plus any three-word phrase, or cluster
of three or more words, that appears only in private commits. It cannot catch a **semantic**
leak, because "a rate limiter that trusted a spoofable header" contains no forbidden token.
The structural split above is what handles those. If the gate trips, the run fails and the
README keeps its last good content.

**In CI the gate names only the kind of problem, never the text.** Actions logs on a public
repo are public, so printing what it blocked would publish the leak it just stopped. Run it
locally (below) to see the detail.

## Setup

**The main token** is fine-grained and read-only, named `PROFILE_READ_TOKEN`. Settings → Developer
settings → Personal access tokens → Fine-grained tokens.

- **Permissions:** Contents: Read-only (Metadata comes with it). Nothing else — no write
  permissions of any kind.
- **Repository access** decides whose private work gets counted. *All repositories* counts
  every private repo the token's **owner** has. A token owned by your personal account can
  count your personal private repos but not an organisation's private ones — those would
  need a token owned by that org (see `PROFILE_ORG_READ_TOKEN` below).
- **Public repos need no grant.** GitHub lets every token read every public repository, so
  the GoodStuffSoftware public repos are covered regardless.
- Expiry is your call. A token with an expiry date fails loudly when it lapses; one without
  stays valid until you delete it.

The run lists every repo the token can see, and also asks for each repo named in
`projects.json` directly, in case the listing misses org repos. A named repo it cannot see,
or one whose commits it cannot read, fails the run instead of quietly
disappearing. If it can see nothing at all, the run fails rather than publishing an empty
week.

> **Be clear-eyed about what this token is.** It can read your private code. The promise is
> *the script reads your private commits and does not forward them* — enforced by code and
> the gate, not by the credential.

**Add it as a secret of the `digest` environment — never as a repository secret.** Settings
→ Environments → `digest` → Environment secrets. The environment already exists and only
`main` may use it. That rule is load-bearing: a repository secret is readable by a workflow
file pushed to *any* branch, and the cloud routine can push `claude/*` branches — so a
repository secret would hand the routine the very credential this design keeps from it.

**Optional: `DISCORD_WEBHOOK_URL`**, also in the `digest` environment — a channel-scoped
webhook, not an account credential. Unset, the Discord step no-ops.

**No Anthropic API key.** The prose is written by a Claude cloud routine on the owner's own
subscription. Manage it at [claude.ai/code/routines](https://claude.ai/code/routines) — it
needs the Claude GitHub app to have access to this repository.

**Optional: `PROFILE_ORG_READ_TOKEN`**, also in the `digest` environment. A second
fine-grained token with the same read-only permissions, owned by the organisation, for its
private repositories. It is used only for repos named in `projects.json` that
`PROFILE_READ_TOKEN` cannot read, never to list repos. Name a private org repo only after this
secret is set, because a named repo that no token can read fails every run.

## The data branch

`digest-input` is a public branch, and that is fine. It holds only what the digest itself
would show: public commit subjects (already public), released private projects by label and
subject (opted in on purpose), and every other private repo as unnamed counts and a type
histogram (never a subject, never a name).

## Schedule

- **Payload**: `0 3 * * *` (03:00 UTC), plus `workflow_dispatch` and a push to
  `scripts/projects.json` on `main`.
- **Routine**: 13:00 UTC (9am Eastern), on the owner's Claude subscription. The payload job
  runs ten hours earlier on purpose — GitHub delays scheduled runs by hours (5–7 hours late
  has been observed on this repo), and the margin keeps the payload ahead of the routine.
- **Publish**: `0 15 * * *` (15:00 UTC), plus `workflow_dispatch`. Deliberately a schedule,
  not a push trigger: on push, GitHub runs the *pushed branch's* copy of a workflow, so a
  push-triggered publish would let whatever the routine pushed decide what runs beside the
  token. A scheduled run always uses `main`'s copy. It must also land on the same UTC day as
  the payload, because the gate requires every day label of the current window.
- **Watchdog**: once the secret is configured, the payload job reads the `generated` date
  out of `digest.json` on `main`. Null (never published) is fine. Anything older than 72
  hours fails the job loudly — the routine or the publish step has stopped producing
  digests, and that is worth an email.

## Checking it yourself

```bash
PAYLOAD_ONLY=1 GH_READ_TOKEN=… GH_USER=msantoro12 node scripts/build-digest.mjs
```

Prints the exact bytes the routine is about to receive, and stops. If a private repo's commit
subject or name ever appears in that output, the boundary is broken — that is the check worth
running after touching the script. Add `DIGEST_DAYS=10` when the last five days happen to have
no private activity, or the check has nothing to catch.

```bash
DIGEST_PROSE_FILE=some-leaky-file.md DRY_RUN=1 GH_READ_TOKEN=… GH_USER=msantoro12 node scripts/build-digest.mjs
```

Runs the gate against a file you control, `DRY_RUN=1` so nothing is written. Point it at
deliberately leaky prose to confirm the gate still catches things.

## Naming a project

Add it to `scripts/projects.json` with a `label` to give a public repo a friendlier name than
its slug. Private repos stay anonymous whether or not they are listed, unless marked released.

For a listed repo that GitHub reports as public, the words of its label and repo name also
count as public vocabulary for the gate, even in a week with no push to it. The file's own
`"private"` flag plays no part, and an unreleased private repo's name never counts.

## Released private projects

Some private repos hold work that is fine to talk about, such as a shipped product: the
source stays private, the work does not. Mark one with `"released": true` in `scripts/projects.json`
and the digest reports it **exactly like a public repo**: its `label` (or the repo name) and
its commit subjects go into the payload, its subjects are left out of the private canary
corpus, it no longer counts as a `[REDACTED]` repo, and its label words count as public
vocabulary for the gate. Logs and errors may name it.

```json
"msantoro12/best-sudoku": { "label": "Best Sudoku", "private": true, "released": true }
```

- **Default-deny.** Only the JSON boolean `true` releases a repo. A missing flag, a typo in
  the key, `"yes"`, or the string `"true"` all leave it redacted. Keys match GitHub names
  case-insensitively.
- **Adding one** is a single-line change on `main`; a push to `projects.json` re-runs the
  payload job. Then run the `PAYLOAD_ONLY=1` check above: the repo should appear under its
  label and no other private repo's name should.
- **Everything committed in the window becomes public prose**, commit subjects included,
  unless the fields below hold it back. Read its recent log before flipping the flag.

### A project still in development

Two optional fields, read only on a private repo with `"released": true`:

```json
"owner/repo": { "label": "Project name", "released": true, "from": "2027-01-01", "inDevelopment": true }
```

| Field | Effect |
|---|---|
| `"from": "YYYY-MM-DD"` | Commits authored before that date (UTC) are held back. A value that is not a valid date holds back every commit of the repo. |
| `"inDevelopment": true` | The payload calls it `Project name (in development)`, the writer is told never to present it as released, available or dated, and the word filter below applies. Any value except `false` turns it on. |

The word filter holds back a whole subject line, scope included, if it contains any of:
security, rule(s), admin, impersonat\*, sign-in / signin / sign in, login, auth\* or
oauth\* (not "author"), token(s), secret(s), permission(s), credential(s), key(s), IAM, App
Check, HMAC, bypass\*, leak\*, vulnerab\*, exploit\*, CVE, billing, pricing, tester(s), PII,
email(s), Firestore, schema(s), migration(s). A `*` matches any ending. Case is ignored.

**The filter has limits.** It matches words, so a sensitive subject worded any other way goes
through. A released private entry with a field this script does not know (a typo, say) holds
back every commit of that repo. Check the payload (below) before and after
turning a project on.

A held-back subject is treated like a private one by the gate. The log shows only how many
were held, and they are not counted anywhere in the payload.

## Things to know

- **GitHub disables scheduled workflows after 60 days of repo inactivity.** It emails you
  first. This job commits when something changes, which usually counts — but a quiet stretch
  can still trip it. Re-enable from the Actions tab.
- **Dates are relative and author-based**, never timestamps. Author date, not push date —
  "what I did Tuesday" should mean Tuesday.
- **The profile repo itself is excluded**, so the bot's nightly commits never count as work.
- **Only commits you authored count.** A fork carries its upstream's history, so without
  this, forking someone's repo would put *their* commits on your profile as yours. Your own
  commits on a fork do show up. A commit is yours if GitHub matches it to your login or to
  your no-reply address (`<user id>+<login>@users.noreply.github.com`). The run looks up the
  id itself and fails if it cannot.
- **`backup/*` branches are skipped** in every repo, before the limit of 15 branches per repo.
- **A failed run leaves the last good README in place.** Failing loud and stale beats failing
  quiet and wrong.
