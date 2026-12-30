#!/usr/bin/env node
// D-87: for CI and for a look before a commit. Every file of
// infra/n8n/workflows must hold nothing that does not belong in git (a link of a
// sheet, a chat, a phone, a mail, a token, ids of the instance and of the
// credentials), and the file with the real values must not be in git.
// Prints the place and the reason, never the value. Exit 1 on any finding.
import { execFileSync } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findLeaks } from './sanitize.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const WORKFLOWS = join(ROOT, 'infra/n8n/workflows');

const problems = [];
for (const name of (await readdir(WORKFLOWS)).filter((n) => n.endsWith('.json')).sort()) {
  let workflow;
  try {
    workflow = JSON.parse(await readFile(join(WORKFLOWS, name), 'utf8'));
  } catch {
    problems.push(`${name}: not JSON`);
    continue;
  }
  if (!Array.isArray(workflow.nodes)) {
    problems.push(`${name}: no nodes`);
    continue;
  }
  for (const leak of findLeaks(workflow)) {
    problems.push(`${name} ${leak.path || '(root)'}: ${leak.reason}`);
  }
}

// outside a git checkout the question has no answer: skip it, not fail
try {
  const tracked = execFileSync('git', ['ls-files', 'infra/n8n/local.json'], {
    cwd: ROOT,
    encoding: 'utf8',
  }).trim();
  if (tracked) problems.push('infra/n8n/local.json is tracked in git: it must not be there');
} catch {
  // not a checkout
}

if (problems.length) {
  console.error('The n8n workflows contain something that must not be in git:');
  for (const problem of problems) console.error(`  ${problem}`);
  console.error('Replace the values with REPLACE_WITH_… placeholders (npm run n8n:export does this itself).');
  process.exit(1);
}
console.log('The n8n workflows are clean.');
