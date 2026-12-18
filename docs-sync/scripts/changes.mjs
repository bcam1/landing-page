// What changed between two versions of docs-sync/sources.json, as markdown, for the sync PR and
// the daily updates issue. Also the shared facts about repos.json the other scripts use.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// here is docs-sync/; root is the landing-page checkout.
export const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const root = path.resolve(here, '..');
export const SYNC_BRANCH = 'sync/docs-repos';
export const { repos } = JSON.parse(fs.readFileSync(path.join(here, 'repos.json'), 'utf8'));

// Where a repo's mirror lives under content/. docusaurus.config.js reads it from there.
export const dirOf = (entry) => entry.dir ?? entry.repo;

// What the site copies from a repo.
const BASE_PATHS = ['docs', 'static', 'sidebars.js'];
const VERSIONED_PATHS = ['versioned_docs', 'versioned_sidebars', 'versions.json'];
export const pathsOf = (entry) => (entry.versioned ? [...BASE_PATHS, ...VERSIONED_PATHS] : BASE_PATHS);

const git = (args) => execFileSync('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] }).toString();

export function refExists(ref) {
  try {
    git(['rev-parse', '--verify', '--quiet', ref]);
    return true;
  } catch {
    return false;
  }
}

// sources.json's pins at a git ref, or in the working tree when ref is null. Empty if it is not
// there.
export function readLock(ref) {
  try {
    const text = ref
      ? git(['show', `${ref}:docs-sync/sources.json`])
      : fs.readFileSync(path.join(here, 'sources.json'), 'utf8');
    return JSON.parse(text).repos ?? {};
  } catch {
    return {};
  }
}

// One entry per repo whose copied content differs between two locks.
export function changedBetween(before, after) {
  return repos
    .filter((r) => after[r.id] && after[r.id].content !== before[r.id]?.content)
    .map((r) => ({
      id: r.id,
      repo: after[r.id].repo,
      from: before[r.id]?.repo === after[r.id].repo ? before[r.id]?.commit ?? null : null,
      to: after[r.id].commit,
      ...(r.versioned ? { versionsFrom: before[r.id]?.versions ?? null, versionsTo: after[r.id].versions ?? null } : {}),
      formatFrom: before[r.id]?.format ?? null,
      formatTo: after[r.id].format,
    }));
}

const short = (sha) => sha.slice(0, 7);

export function table(changes) {
  const rows = changes.map(({ id, repo, from, to }) => {
    const change = from
      ? `[\`${short(from)}…${short(to)}\`](https://github.com/${repo}/compare/${from}...${to})`
      : `new at [\`${short(to)}\`](https://github.com/${repo}/commit/${to})`;
    return `| [${id}](https://github.com/${repo}) | ${repo.split('/')[0]} | ${change} |`;
  });
  return ['| Docs repo | Org | What changed |', '|---|---|---|', ...rows].join('\n');
}

export const repoList = (changes) => changes.map(({ id }) => id).join(', ');

// Changes that need a matching edit in this repo, not just a merge: a new or retired OpCon
// version (docusaurus.config.js labels each one), or a repo whose markdown format changed
// (docusaurus.config.js keeps the MDX repos in MDX_SOURCE_REPOS).
export function needsConfig(changes) {
  const notes = [];
  for (const c of changes) {
    if (c.versionsTo && c.versionsFrom && JSON.stringify(c.versionsFrom) !== JSON.stringify(c.versionsTo)) {
      const added = c.versionsTo.filter((v) => !c.versionsFrom.includes(v));
      const removed = c.versionsFrom.filter((v) => !c.versionsTo.includes(v));
      notes.push(`- **${c.id}** versions.json changed${added.length ? `: adds ${added.join(', ')}` : ''}${removed.length ? `${added.length ? ';' : ':'} drops ${removed.join(', ')}` : ''}. Update the \`${c.id}\` plugin's \`versions\` in \`app/docusaurus.config.js\` in this PR, so each version keeps its label and \`v<version>\` path.`);
    }
    if (c.formatFrom && c.formatFrom !== c.formatTo) {
      notes.push(`- **${c.id}** now builds as \`${c.formatTo}\` in its own repo (was \`${c.formatFrom}\`). Check \`MDX_SOURCE_REPOS\` in \`app/docusaurus.config.js\`.`);
    }
  }
  return notes;
}

// The sync PR's description: everything the working tree's sources.json changes against base.
// build is 'passed', 'failed', or null when this run did not build the site and so says nothing.
export function prBody({ base = 'origin/main', build = null, run = '', syncFailed = false } = {}) {
  const changes = changedBetween(readLock(base), readLock(null));
  const config = needsConfig(changes);
  const status = [
    config.length ? `### Needs a change here before merging\n\n${config.join('\n')}` : '',
    build === 'passed' ? 'The site builds with these changes.' : '',
    build === 'failed'
      ? `**The site does not build with these changes.** See the [workflow run](${run}) for the error, and fix it in the docs repo (or in \`patch-content.sh\` here) before merging.`
      : '',
    syncFailed ? `**Some docs repos could not be synced.** See the [workflow run](${run}).` : '',
  ].filter(Boolean);

  return `${[
    `Brings the docs below in from their docs repos. \`content/\` is a verbatim copy of each repo's
\`main\`; nothing in it is edited here. Each run of **Sync docs repos** adds to this PR until it is
merged; it never merges itself. Merging it runs the deploy workflow, which publishes the site.`,
    changes.length ? table(changes) : 'Nothing on this branch differs from `main` yet.',
    ...status,
    run ? `Last updated by [this run](${run}).` : '',
  ].filter(Boolean).join('\n\n')}\n`;
}
