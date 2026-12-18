#!/usr/bin/env node
// Write the description of the sync PR: every docs repo the sync/docs-repos branch changes against
// main, with a link to what changed in that repo. Run with the sync branch checked out.
//
// Usage:
//   node docs-sync/scripts/sync-pr-body.mjs [--base <ref>] [--build passed|failed] [--run <url>]
//                                           [--sync-failed] > body.md

import { prBody } from './changes.mjs';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i === -1 ? fallback : args[i + 1];
};

process.stdout.write(prBody({
  base: opt('--base', 'origin/main'),
  build: opt('--build', null),
  run: opt('--run', ''),
  syncFailed: args.includes('--sync-failed'),
}));
