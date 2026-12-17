#!/usr/bin/env node
// Mirror each docs repo the site builds from into content/<dir>/, and pin it in sources.json.
//
// For every repo in repos.json this copies docs/, static/ and sidebars.js (and, for a versioned
// repo, versioned_docs/, versioned_sidebars/ and versions.json) exactly as they are at <ref>
// (default origin/main), and records the commit in sources.json. Files are read from git's object
// store through a throwaway index, so a source clone's working tree, index and checked-out branch
// are never touched. The copy is verbatim: the Docusaurus 3 fixes in patch-content.sh run at
// build time, on the build's own checkout, and are never committed.
//
// Usage:
//   node docs-sync/scripts/sync.mjs [--source <dir>] [--ref <ref>] [--no-fetch] [--only id,id]
//                                   [--changed | --check | --verify] [--report <file>]
//
//   --source    folder holding the source clones (default: the folder landing-page is cloned in,
//               so clones next to it are used). A repo that is not there, or whose origin is a
//               different repo, is cloned once (shallow) into docs-sync/.cache/repos/.
//   --ref       ref to mirror (default: origin/main)
//   --no-fetch  use the clones as they are; do not fetch first
//   --only      sync only these repo ids
//   --changed   sync only repos whose copied content moved since sources.json. A repo whose
//               branch head still matches sources.json is skipped without being fetched. A newer
//               commit that changed nothing this site copies (a workflow or README change, say)
//               is skipped too, so sources.json only moves when the content does. This is what
//               the sync workflow runs.
//   --check     find what --changed would update, and change nothing. This is what the daily
//               check runs.
//   --verify    change nothing, fetch nothing: check that content/ is exactly what sources.json
//               pins (no hand edits, nothing missing or ignored), and that repos.json and
//               docusaurus.config.js list the same repos. This is what the PR check runs.
//   --report    write the repos this run updated (with --check, would update) to <file>, as JSON
//
// Private repos (for example in Continuous-GHE) are read with a token from the environment:
// DOCS_SYNC_TOKEN_<ORG> (the org in capitals, other characters as _, so
// DOCS_SYNC_TOKEN_CONTINUOUS_GHE), or DOCS_SYNC_TOKEN for every org. Without one, repos are read
// anonymously, which works for public repos.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dirOf, here, pathsOf, readLock, repos, root } from './changes.mjs';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i === -1 ? fallback : args[i + 1];
};
const sourceDir = path.resolve(opt('--source', path.resolve(root, '..')));
const ref = opt('--ref', 'origin/main');
const fetch = !args.includes('--no-fetch');
const only = opt('--only', '').split(',').filter(Boolean);
const verifyOnly = args.includes('--verify');
const checkOnly = args.includes('--check');
const changedOnly = checkOnly || args.includes('--changed');
const reportPath = opt('--report', '');

for (const id of only) {
  if (!repos.some((r) => r.id === id)) {
    console.error(`Unknown repo id: ${id}. The ids are in docs-sync/repos.json.`);
    process.exit(2);
  }
}

const lockPath = path.join(here, 'sources.json');
const lock = { repos: readLock(null) };

const git = (cwd, gitArgs, extra = {}) =>
  execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'gc.auto=0', ...gitArgs], {
    cwd,
    maxBuffer: 1 << 30,
    stdio: ['ignore', 'pipe', 'pipe'],
    ...extra,
  });

// The clone URL, with a token for the repo's org if the environment has one. The token never
// reaches a log line: errors print git's stderr, which redacts credentials in URLs.
function remoteUrl(repo) {
  const org = repo.split('/')[0];
  const token = process.env[`DOCS_SYNC_TOKEN_${org.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`]
    || process.env.DOCS_SYNC_TOKEN;
  return token ? `https://x-access-token:${token}@github.com/${repo}.git` : `https://github.com/${repo}.git`;
}

const sameRepo = (url, repo) =>
  url.toLowerCase().replace(/\.git$/, '').replace(/\/$/, '').endsWith(`/${repo.toLowerCase()}`)
  || url.toLowerCase().replace(/\.git$/, '').endsWith(`:${repo.toLowerCase()}`);

function cloneFor(entry) {
  const name = entry.repo.split('/')[1];
  const sibling = path.join(sourceDir, name);
  if (fs.existsSync(path.join(sibling, '.git'))) {
    let url = '';
    try {
      url = git(sibling, ['config', '--get', 'remote.origin.url']).toString().trim();
    } catch {
      // No origin: fall through to the cache.
    }
    if (sameRepo(url, entry.repo)) return { cwd: sibling, shallow: false };
    console.log(`  ${sibling} is not a clone of ${entry.repo}; using docs-sync/.cache instead`);
  }
  const cached = path.join(here, '.cache', 'repos', entry.repo.replace('/', '__'));
  if (!fs.existsSync(path.join(cached, 'HEAD'))) {
    const branch = ref.split('/').slice(1).join('/');
    console.log(`  cloning ${entry.repo}`);
    fs.mkdirSync(path.dirname(cached), { recursive: true });
    execFileSync('git', ['clone', '--quiet', '--bare', '--depth', '1', '--single-branch',
      '--branch', branch, remoteUrl(entry.repo), cached], { stdio: ['ignore', 'inherit', 'inherit'] });
    // A bare clone keeps the branch as refs/heads/<branch>; keep it as <remote>/<branch> too, so
    // <ref> means the same thing here as in a sibling clone.
    git(cached, ['config', 'remote.origin.fetch', `+refs/heads/*:refs/remotes/origin/*`]);
    git(cached, ['update-ref', `refs/remotes/${ref}`, `refs/heads/${branch}`]);
  }
  return { cwd: cached, shallow: true };
}

// The head of <ref>'s branch on GitHub, read without cloning or fetching.
function remoteHead(repo) {
  const branch = ref.split('/').slice(1).join('/');
  const out = execFileSync('git', ['ls-remote', remoteUrl(repo), `refs/heads/${branch}`],
    { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  const sha = out.split(/\s/)[0];
  if (!sha) throw new Error(`${repo} has no branch ${branch}`);
  return sha;
}

const exists = (cwd, spec) => {
  try {
    git(cwd, ['cat-file', '-e', `${ref}:${spec}`]);
    return true;
  } catch {
    return false;
  }
};

// The object ids of everything this site copies from a repo. Equal ids mean identical content,
// whichever commit they came from.
const contentId = (cwd, entry) => pathsOf(entry)
  .filter((p) => exists(cwd, p))
  .map((p) => `${p}=${git(cwd, ['rev-parse', `${ref}:${p}`]).toString().trim()}`)
  .join(' ');

// Write a tree from <ref> into dest without touching the clone's own index or worktree.
function exportTree(cwd, treePath, dest) {
  const index = path.join(os.tmpdir(), `docs-sync-${process.pid}.idx`);
  const env = { ...process.env, GIT_INDEX_FILE: index };
  try {
    git(cwd, ['read-tree', `${ref}:${treePath}`], { env });
    fs.mkdirSync(dest, { recursive: true });
    git(cwd, ['--work-tree', dest, 'checkout-index', '--all', '--force'], { env });
  } finally {
    fs.rmSync(index, { force: true });
  }
}

function exportFile(cwd, filePath, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, git(cwd, ['show', `${ref}:${filePath}`]));
}

// The source site's markdown.format; Docusaurus defaults to mdx. docusaurus.config.js reads
// MDX_SOURCE_REPOS for this, and the sync PR says when a repo's format changes.
function markdownFormat(cwd) {
  if (!exists(cwd, 'docusaurus.config.js')) return 'mdx';
  const config = git(cwd, ['show', `${ref}:docusaurus.config.js`]).toString();
  const markdown = config.match(/markdown\s*:\s*\{[\s\S]*?\n\s*\}/);
  const format = markdown?.[0].match(/format\s*:\s*['"](md|mdx|detect)['"]/);
  return format ? format[1] : 'mdx';
}

function versionsAt(cwd) {
  try {
    return JSON.parse(git(cwd, ['show', `${ref}:versions.json`]).toString());
  } catch {
    return undefined;
  }
}

if (verifyOnly) process.exit(verify());

const fetched = new Set();
const updated = [];
let failures = 0;

for (const entry of repos) {
  if (only.length && !only.includes(entry.id)) continue;
  const dest = path.join(root, 'content', dirOf(entry));
  const previous = lock.repos[entry.id];
  // A pinned repo whose folder has gone is copied again. The daily check does not check out
  // content/, so there the pins alone decide; --verify is what catches a missing folder.
  const present = checkOnly || fs.existsSync(path.join(dest, 'docs'));
  try {
    if (changedOnly && previous?.content && present && previous.repo === entry.repo
        && previous.commit === remoteHead(entry.repo)) continue;
    console.log(`${entry.id} <- ${entry.repo}`);
    const { cwd, shallow } = cloneFor(entry);
    if (fetch && !fetched.has(cwd)) {
      const [remote, ...branch] = ref.split('/');
      const target = shallow ? remoteUrl(entry.repo) : remote;
      git(cwd, ['fetch', '--quiet', ...(shallow ? ['--depth', '1'] : []), target,
        `+refs/heads/${branch.join('/')}:refs/remotes/${ref}`]);
      fetched.add(cwd);
    }
    const commit = git(cwd, ['rev-parse', `${ref}^{commit}`]).toString().trim();
    const committed = git(cwd, ['log', '-1', '--format=%cI', commit]).toString().trim();
    const content = contentId(cwd, entry);
    if (!content.startsWith('docs=')) throw new Error(`${entry.repo} has no docs/ folder at ${ref}`);
    if (changedOnly && previous?.content === content && present) {
      console.log(`  ${commit.slice(0, 7)} changed nothing this site copies`);
      continue;
    }
    const versions = entry.versioned ? versionsAt(cwd) : undefined;
    const change = {
      id: entry.id,
      repo: entry.repo,
      from: previous?.commit ?? null,
      to: commit,
      ...(entry.versioned ? { versionsFrom: previous?.versions ?? null, versionsTo: versions ?? null } : {}),
    };
    if (checkOnly) {
      console.log(`  ${(previous?.commit ?? 'new').slice(0, 7)} -> ${commit.slice(0, 7)}: has updates`);
      updated.push(change);
      continue;
    }

    fs.rmSync(dest, { recursive: true, force: true });
    for (const p of pathsOf(entry)) {
      if (!exists(cwd, p)) continue;
      const type = git(cwd, ['cat-file', '-t', `${ref}:${p}`]).toString().trim();
      if (type === 'tree') exportTree(cwd, p, path.join(dest, p));
      else exportFile(cwd, p, path.join(dest, p));
    }

    lock.repos[entry.id] = {
      repo: entry.repo,
      ...(dirOf(entry) !== entry.repo ? { dir: dirOf(entry) } : {}),
      ref,
      commit,
      committed,
      content,
      format: markdownFormat(cwd),
      ...(versions ? { versions } : {}),
    };
    updated.push(change);
  } catch (err) {
    failures++;
    console.error(`  ${entry.id} FAILED: ${(err.stderr?.toString() || err.message).trim()}`);
  }
}

// Keep repos.json order, and drop entries (and mirrored folders) for repos no longer listed.
const listed = new Set(repos.map((r) => r.id));
for (const [id, pin] of Object.entries(lock.repos)) {
  if (listed.has(id) || checkOnly) continue;
  const dir = pin.dir ?? pin.repo;
  console.log(`${id} is no longer in repos.json: removing content/${dir}`);
  fs.rmSync(path.join(root, 'content', dir), { recursive: true, force: true });
}
lock.repos = Object.fromEntries(repos.filter((r) => lock.repos[r.id]).map((r) => [r.id, lock.repos[r.id]]));
if (!checkOnly) {
  fs.writeFileSync(lockPath, `${JSON.stringify({
    $comment: 'Written by docs-sync/scripts/sync.mjs: what content/ holds from each docs repo. Do not edit by hand.',
    ...lock,
  }, null, 2)}\n`);
}
if (reportPath) fs.writeFileSync(reportPath, `${JSON.stringify(updated, null, 2)}\n`);

console.log(`\n${updated.length} repo(s) ${checkOnly ? 'with updates' : 'updated'}${updated.length ? `: ${updated.map((u) => u.id).join(', ')}` : ''}.`);
if (failures) console.log(`${failures} repo(s) failed.`);
process.exit(failures ? 1 : 0);

// ---------------------------------------------------------------------------------------------

// content/ against sources.json, and repos.json against docusaurus.config.js. Returns the exit
// code. Reads the working tree as git would commit it (so .gitignore and .gitattributes count),
// through a throwaway index; nothing is staged.
function verify() {
  const problems = [];

  // 1. repos.json and docusaurus.config.js read the same folders.
  const config = fs.readFileSync(path.join(root, 'app', 'docusaurus.config.js'), 'utf8');
  const inConfig = new Set([...config.matchAll(/\.\.\/content\/([^/'"]+\/[^/'"]+)\/(?:docs|sidebars\.js)['"]/g)].map((m) => m[1]));
  const inRepos = new Set(repos.map(dirOf));
  for (const dir of inConfig) {
    if (!inRepos.has(dir)) problems.push(`docusaurus.config.js reads content/${dir}, which is not in docs-sync/repos.json`);
  }
  for (const entry of repos) {
    if (!inConfig.has(dirOf(entry))) problems.push(`${entry.id} is in docs-sync/repos.json, but docusaurus.config.js does not read content/${dirOf(entry)}`);
  }

  // 2. Each repo's folder is byte for byte what its pin says.
  const index = path.join(os.tmpdir(), `docs-sync-verify-${process.pid}.idx`);
  const env = { ...process.env, GIT_INDEX_FILE: index };
  try {
    git(root, ['read-tree', '--empty'], { env });
    git(root, ['add', '-A', '--', 'content'], { env });
    const tree = git(root, ['write-tree'], { env }).toString().trim();
    const idOf = (p) => {
      try {
        return git(root, ['rev-parse', `${tree}:${p}`]).toString().trim();
      } catch {
        return null;
      }
    };
    const top = new Set(git(root, ['ls-tree', '-d', '--name-only', `${tree}:content`]).toString().split('\n').filter(Boolean));
    const known = new Set(repos.map((r) => dirOf(r).split('/')[0]));
    for (const dir of top) {
      if (!known.has(dir)) problems.push(`content/${dir} is not a docs-sync folder`);
    }
    for (const org of known) {
      if (!top.has(org)) continue;
      const children = git(root, ['ls-tree', '--name-only', `${tree}:content/${org}`]).toString().split('\n').filter(Boolean);
      for (const child of children) {
        if (!inRepos.has(`${org}/${child}`)) problems.push(`content/${org}/${child} is not in docs-sync/repos.json`);
      }
    }
    for (const entry of repos) {
      if (only.length && !only.includes(entry.id)) continue;
      const pin = lock.repos[entry.id];
      const dir = `content/${dirOf(entry)}`;
      if (!pin) {
        problems.push(`${entry.id} has no pin in sources.json; run sync.mjs --only ${entry.id}`);
        continue;
      }
      if (pin.repo !== entry.repo) problems.push(`${entry.id} is pinned from ${pin.repo}, but repos.json says ${entry.repo}; run sync.mjs --only ${entry.id}`);
      const want = Object.fromEntries(pin.content.split(' ').map((kv) => kv.split('=')));
      for (const p of pathsOf(entry)) {
        const have = idOf(`${dir}/${p}`);
        if ((want[p] ?? null) === have) continue;
        if (!have) problems.push(`${dir}/${p} is missing (sources.json pins ${want[p].slice(0, 7)})`);
        else if (!want[p]) problems.push(`${dir}/${p} is not in ${entry.repo} at ${pin.commit.slice(0, 7)}`);
        else problems.push(`${dir}/${p} differs from ${entry.repo} at ${pin.commit.slice(0, 7)}: edit the docs repo instead, or run sync.mjs --only ${entry.id}`);
      }
      const extra = (idOf(dir) ? git(root, ['ls-tree', '--name-only', `${tree}:${dir}`]).toString().split('\n').filter(Boolean) : [])
        .filter((name) => !pathsOf(entry).includes(name));
      for (const name of extra) problems.push(`${dir}/${name} is not something docs-sync copies`);
    }
    // Files git would not commit (ignored) are part of the copy but not of the tree above, so
    // they show up as a difference; name them, since that is the fix.
    const ignored = git(root, ['ls-files', '--others', '--ignored', '--exclude-standard', '--', 'content']).toString().split('\n').filter(Boolean);
    for (const file of ignored.slice(0, 20)) problems.push(`${file} is ignored by .gitignore, so it would not be committed`);
    if (ignored.length > 20) problems.push(`...and ${ignored.length - 20} more ignored files under content/`);
  } finally {
    fs.rmSync(index, { force: true });
  }

  if (problems.length) {
    console.error(`content/ does not match docs-sync/sources.json:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    console.error('\ncontent/ is a mirror of the docs repos. Change a page in its own repo; the daily check brings it in.');
    return 1;
  }
  console.log(`content/ matches docs-sync/sources.json for ${only.length || repos.length} repo(s), and docusaurus.config.js reads the same ${repos.length} repos.`);
  return 0;
}
