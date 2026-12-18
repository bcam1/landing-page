# docs-sync: the docs repos, mirrored into this site

help.smatechnologies.com is built from 56 docs repos (OpCon, the agents, the connectors, Deploy,
the trainings and the rest). `content/` holds a verbatim copy of each one, committed here, and
`docs-sync/sources.json` pins the exact commit each copy came from. This is the same mechanism
continuous-knowledge uses for its `opcon-integrations/` folder.

A docs repo stays the place a page is written and reviewed. When its `main` changes, a daily
check notices, a sync workflow copies the change here on one branch, and merging that branch's PR
is what publishes it. Nothing is downloaded from Azure blob storage at deploy time any more,
except the OpCon API reference (`api/`).

```
docs repo (main) --daily check--> issue: "Docs repo updates waiting"
                 --Sync docs repos--> branch sync/docs-repos --PR, review, merge--> main --deploy.yml--> site
```

## What is here

| Path | What it is |
|---|---|
| `docs-sync/repos.json` | The docs repos the site builds from. Edit this (and `app/docusaurus.config.js`) to add or remove one. |
| `docs-sync/sources.json` | Written by the sync: the commit, date and content ids each folder in `content/` came from. Never edit by hand. |
| `content/<org>/<repo>/` | The mirror: `docs/`, `static/` and `sidebars.js` of each repo; for `opcon-docs` also `versioned_docs/`, `versioned_sidebars/` and `versions.json`. Never edit by hand. |
| `docs-sync/scripts/sync.mjs` | Copies, checks and verifies. |
| `docs-sync/scripts/changes.mjs` | What changed between two pins, as markdown (shared by the next two). |
| `docs-sync/scripts/updates-issue.mjs` | Keeps the "Docs repo updates waiting" issue current. |
| `docs-sync/scripts/sync-pr-body.mjs` | Writes the sync PR's description. |
| `.github/workflows/docs-check.yml` | **Check docs repos**: daily at 13:00 UTC, and by hand. Changes nothing in the repo. |
| `.github/workflows/docs-sync.yml` | **Sync docs repos**: by hand, or from the issue's link. Commits to `sync/docs-repos`. |
| `.github/workflows/docs-verify.yml` | **Verify docs mirror**: on PRs that touch `content/` or `docs-sync/`. |

## The daily cycle

1. **Check docs repos** runs at 13:00 UTC (8 a.m. Central in daylight time). For each repo it asks
   GitHub for the head of `main`; a repo whose head is still the pinned commit is skipped without
   being fetched. A newer commit that changed nothing the site copies (a workflow or README change)
   is ignored too.
2. If anything is waiting, it opens or updates one issue labelled `docs-repo-updates`, with a table
   of the repos and links to what changed, and adds a comment (the notification). Set the
   repository variable `UPDATES_ASSIGNEE` to a GitHub login to have the issue assigned to that
   person and the comment mention them. When nothing is waiting, it closes the issue.
3. **Sync docs repos** (Actions tab, Run workflow, or the issue's link) copies the changed repos to
   `content/`, checks the copy with `--verify`, commits to `sync/docs-repos`, builds the site, and
   pushes. Its run summary and the issue carry an **Open the PR** link with the title and
   description filled in. If the PR is already open, the run updates its description instead.
   Every later run adds to the same branch until the PR is merged; it never force-pushes and never
   merges.
4. Review the PR (the table links each repo's compare view) and merge it. The push to `main` runs
   `deploy.yml`, which publishes the site.

Some changes need an edit here as well as the merge. The PR description and the issue say so
under **Needs a change here before merging**:

- **A new or retired OpCon version** (`opcon-docs` `versions.json` changed). Add or remove the
  version in the `opcon-docs` plugin's `versions` in `app/docusaurus.config.js`, so it keeps its
  label and `v<version>` path, and make that commit on the sync branch.
- **A repo's markdown format changed** in its own `docusaurus.config.js`. Check `MDX_SOURCE_REPOS`
  in `app/docusaurus.config.js`.

## Running it locally

Node 20 or later and git are all it needs. It reads the docs repos from clones next to this one
(your GitHub folder), and fetches them first; a repo you have not cloned is cloned once, shallow,
into `docs-sync/.cache/repos/` (ignored by git). A clone's working tree, index and branch are
never touched: files are read from git's object store.

```sh
node docs-sync/scripts/sync.mjs --check            # what is waiting; changes nothing
node docs-sync/scripts/sync.mjs --changed          # bring in what changed
node docs-sync/scripts/sync.mjs --only opcon-docs  # one repo (ids are in repos.json)
node docs-sync/scripts/sync.mjs                    # re-copy every repo
node docs-sync/scripts/sync.mjs --verify           # is content/ exactly what sources.json pins?
node docs-sync/scripts/updates-issue.mjs --dry-run --pending pending.json   # the issue, printed
node docs-sync/scripts/sync-pr-body.mjs            # the PR description, printed
```

Other options: `--source <dir>` (where the clones are), `--ref <ref>` (default `origin/main`),
`--no-fetch`, `--report <file>` (the repos updated, as JSON).

To build the site locally after a sync, stage and patch the content, then build:

```sh
bash patch-content.sh
cd app && npm install && npm run build
```

`patch-content.sh` changes your working copy of `content/` (Docusaurus 3 fixes), so put it back
before you commit anything: `git checkout -- content && git clean -fdq content`. `--verify`
fails while the patched files are there, which is how a patched file is kept out of a commit.

## Rules the mirror keeps

- **Verbatim.** `content/` is byte for byte what each repo has at the pinned commit. `--verify`
  rebuilds each folder's git tree and compares it with the source repo's tree ids in
  `sources.json`; any hand edit, a missing or extra file, or a file `.gitignore` would drop fails
  it. `.gitattributes` keeps line-ending conversion and LFS off `content/` so the trees match.
- **Fixes happen at build time.** `patch-content.sh` stages the `opcon-docs` versions into `app/`
  and applies the Docusaurus 3 fixes to the build's own copy. A page that needs a lasting fix is
  fixed in its docs repo.
- **Deletions publish too.** A page deleted from a docs repo leaves the site with the next sync.
  (The blob copy never removed anything, so a page deleted from a repo stayed live.)
- **One branch, one PR, human merge.** The workflows never force-push, never merge, and never
  touch `main`.

## Adding, removing or moving a repo

- **Add**: add a plugin for it in `app/docusaurus.config.js` (path `../content/<org>/<repo>/docs`),
  add an entry to `repos.json`, then run `sync.mjs --only <id>` and commit both with the new
  folder.
- **Remove**: remove the plugin and the `repos.json` entry, then run `sync.mjs`; it deletes the
  folder and the pin.
- **A repo moves** (for example from smatechnologies to Continuous-GHE): change its `repo` and add
  `"dir": "smatechnologies/<repo>"` so the folder, and so every path in `docusaurus.config.js`,
  stays the same. Then run `sync.mjs --only <id>`.

## Private repos

Public smatechnologies repos are read without credentials. A private repo (Continuous-GHE) needs
a read-only token: create a fine-grained token with Contents: read on the repos, and add it as the
repository secret `DOCS_SYNC_TOKEN_CONTINUOUS_GHE`. Locally, set the same variable (or
`DOCS_SYNC_TOKEN` for every org); a sibling clone you can already fetch needs nothing.

## When something fails

- **A repo could not be checked or synced** (renamed, made private, no `main`): the run fails
  with the repo named, and the issue says so. Fix `repos.json` or the token, then run the sync.
- **The site does not build with the changes**: the push still happens and the PR description says
  the build failed, with a link to the run. Fix the page in its docs repo (the next sync brings
  the fix in) or, for a Docusaurus 3 incompatibility, in `patch-content.sh` on the sync branch.
- **Verify fails on a PR**: something edited `content/` by hand. Revert it, and make the change in
  the docs repo.
