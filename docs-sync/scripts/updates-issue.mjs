#!/usr/bin/env node
// Keep the "Docs repo updates waiting" issue in step with what is waiting:
//
//   not synced yet       docs repos with newer content than the sync branch (from --pending,
//                        the report of `sync.mjs --check`)
//   waiting for a PR     repos the sync/docs-repos branch has that main does not
//
// When something is waiting, it opens the issue or updates it, and adds a comment, which is the
// notification. When nothing is waiting, it closes the issue. Runs in GitHub Actions; needs
// GH_TOKEN and GITHUB_REPOSITORY, and reads UPDATES_ASSIGNEE (a GitHub login) if it is set.
//
// Usage:
//   node docs-sync/scripts/updates-issue.mjs --event check|sync --run <url> [--pending <file>]
//                                            [--sync-failed] [--dry-run]
//
//   --dry-run  call GitHub for nothing: print the issue body, the comment and the run summary
//              that would be written. For trying it out locally.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { changedBetween, needsConfig, prBody, readLock, refExists, repoList, root, SYNC_BRANCH, table } from './changes.mjs';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i === -1 ? fallback : args[i + 1];
};
const event = opt('--event', 'check');
const run = opt('--run', '');
const pendingPath = opt('--pending', '');
const syncFailed = args.includes('--sync-failed');
const dryRun = args.includes('--dry-run');

const repo = process.env.GITHUB_REPOSITORY || 'smatechnologies/landing-page';
const assignee = process.env.UPDATES_ASSIGNEE || '';
const LABEL = 'docs-repo-updates';
const TITLE = 'Docs repo updates waiting';

const gh = (ghArgs) => {
  if (dryRun) {
    console.log(`[dry run] would run: gh ${ghArgs.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}`);
    return '';
  }
  return execFileSync('gh', ghArgs, { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] }).toString().trim();
};
const ghRead = (ghArgs) => (dryRun ? null : JSON.parse(gh(ghArgs) || 'null'));
const bodyFile = (text) => {
  const file = path.join(os.tmpdir(), `docs-updates-issue-${process.pid}-${Math.random().toString(36).slice(2)}.md`);
  fs.writeFileSync(file, text);
  if (dryRun) console.log(`\n----- ${path.basename(file)} -----\n${text}\n-----`);
  return file;
};

const pending = pendingPath && fs.existsSync(pendingPath) ? JSON.parse(fs.readFileSync(pendingPath, 'utf8')) : [];
const branchRef = `origin/${SYNC_BRANCH}`;
const onBranch = refExists(branchRef) ? changedBetween(readLock('origin/main'), readLock(branchRef)) : [];
const pr = ghRead(['pr', 'list', '--head', SYNC_BRANCH, '--state', 'open', '--json', 'number,url', '--jq', '.[0]']);
const issue = ghRead(['issue', 'list', '--label', LABEL, '--state', 'open', '--json', 'number', '--jq', '.[0]']);

const today = new Date().toISOString().slice(0, 10);
const syncUrl = `https://github.com/${repo}/actions/workflows/docs-sync.yml`;

// The run's own summary page, so the next step is on the page of the run that was just made.
const writeSummary = (text) => {
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  else if (dryRun) console.log(`\n----- run summary -----\n${text}\n-----`);
};

if (!pending.length && !onBranch.length) {
  writeSummary('### Docs repo updates\n\nEverything is up to date. Nothing is waiting to be synced or merged.');
  if (issue) {
    gh(['issue', 'close', String(issue.number), '--comment',
      `Everything is up to date as of ${today}: no docs repo has newer content, and nothing is waiting for a PR. ([run](${run}))`]);
    console.log(`Closed issue #${issue.number}: nothing waiting.`);
  } else {
    console.log('Nothing waiting.');
  }
  process.exit(0);
}

// The link that opens the PR form with the title and description filled in. GitHub takes them
// from the URL, so a description too long for one falls back to a short one; the next sync run
// writes the full description once the PR exists. The link sits inside a markdown link, where a
// bare ")" would end it, so parentheses are encoded too; encodeURIComponent leaves them alone.
const encode = (text) => encodeURIComponent(text).replace(/[()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
function openPrLink() {
  const base = `https://github.com/${repo}/compare/main...${SYNC_BRANCH}?expand=1&title=${encode('Sync docs from the docs repos')}`;
  const full = `${base}&body=${encode(prBody({ base: 'origin/main' }))}`;
  if (full.length <= 7000) return full;
  const short = `Brings in the docs for ${repoList(onBranch)} from their docs repos. The next run of **Sync docs repos** writes the full description.`;
  return `${base}&body=${encode(short)}`;
}

const sections = [];
if (pending.length) {
  sections.push(`### Not synced yet

${pending.length} docs repo(s) have newer content than this site has:

${table(pending)}

To bring them in, run **[Sync docs repos](${syncUrl})** (Run workflow). It copies them to the \`${SYNC_BRANCH}\` branch, builds the site, and gives you the link to open the PR.`);
}
if (onBranch.length) {
  const config = needsConfig(onBranch);
  sections.push(`### Synced, waiting for a PR

${onBranch.length} docs repo(s) are on the \`${SYNC_BRANCH}\` branch and not yet on \`main\`:

${table(onBranch)}
${config.length ? `\nBefore merging, this site needs a change of its own:\n\n${config.join('\n')}\n` : ''}
${pr
    ? `They are in [PR #${pr.number}](${pr.url}). Review and merge it.`
    : `**[Open the PR](${openPrLink()})**, then review and merge it.`}`);
}
if (syncFailed) sections.push(`**The last run could not reach some docs repos.** See [the run](${run}).`);

const body = `${sections.join('\n\n')}

This issue is kept up to date by the daily **Check docs repos** workflow and by every run of
**Sync docs repos**. It closes itself when nothing is waiting.

Last checked ${today} by [this run](${run}).
`;

const summary = [
  pending.length ? `${pending.length} not synced yet (${repoList(pending)})` : '',
  onBranch.length ? `${onBranch.length} waiting for ${pr ? `PR #${pr.number}` : 'a PR'}` : '',
].filter(Boolean).join('; ');
const mention = assignee ? `@${assignee} ` : '';
const comment = event === 'sync'
  ? `${mention}Synced in [this run](${run}). ${pr ? `[PR #${pr.number}](${pr.url}) is updated.` : `Next: [open the PR](${openPrLink()}).`} Waiting: ${summary}.`
  : `${mention}Daily check, ${today}: ${summary}.`;

let issueUrl;
if (issue) {
  gh(['issue', 'edit', String(issue.number), '--body-file', bodyFile(body)]);
  gh(['issue', 'comment', String(issue.number), '--body-file', bodyFile(comment)]);
  issueUrl = `https://github.com/${repo}/issues/${issue.number}`;
  console.log(`Updated issue #${issue.number}: ${summary}.`);
} else {
  try {
    gh(['label', 'create', LABEL, '--color', '1446c8', '--description', 'Docs repos have updates to bring in']);
  } catch {
    // The label is already there.
  }
  const create = ['issue', 'create', '--title', TITLE, '--label', LABEL, '--body-file', bodyFile(body)];
  if (assignee) create.push('--assignee', assignee);
  issueUrl = gh(create) || `https://github.com/${repo}/issues (new)`;
  if (dryRun) bodyFile(comment);
  console.log(issueUrl);
}

writeSummary(`### Docs repo updates

Waiting: ${summary}. Details are in [the updates issue](${issueUrl}).

${[
  onBranch.length
    ? (pr ? `**[PR #${pr.number}](${pr.url})** has the synced updates. Review and merge it.` : `**[Open the PR](${openPrLink()})** for the synced updates, then review and merge it.`)
    : '',
  pending.length
    ? `To bring ${onBranch.length ? 'in the rest' : 'them in'}, run **[Sync docs repos](${syncUrl})**.`
    : '',
].filter(Boolean).join('\n\n')}`);
