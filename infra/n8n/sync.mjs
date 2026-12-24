#!/usr/bin/env node
// D-87: keeps the workflows of n8n in git and brings them back.
//
//   npm run n8n:export            n8n → infra/n8n/workflows/*.json (cleaned)
//   npm run n8n:import            git → n8n (real values put back, published as in the file)
//   npm run n8n:import -- --dry-run   only says which placeholders have no value
//
// The real values (links of the sheets, the chat of Telegram, the surname) are in
// infra/n8n/local.json, which is not in git (see local.example.json). The raw
// export of n8n holds them, so it lives in a temporary folder outside the
// repository and goes away at once; only the cleaned files are written, and only
// if nothing that looks like a secret is left in any of them.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  findLeaks,
  restoreWorkflow,
  sameWorkflow,
  sanitizeWorkflow,
  slug,
} from './sanitize.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const WORKFLOWS = join(ROOT, 'infra/n8n/workflows');
const LOCAL = join(ROOT, 'infra/n8n/local.json');
// the same compose file and env file as `npm run compose`
const COMPOSE = ['compose', '--env-file', 'apps/call-journal/.env', '-f', 'infra/docker-compose.yaml'];

const docker = (...args) =>
  execFileSync('docker', [...COMPOSE, ...args], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'inherit'],
    encoding: 'utf8',
  });
const n8n = (...args) => docker('exec', '-T', 'n8n', 'n8n', ...args);
// a command of the shell inside the container
const inside = (command) => docker('exec', '-T', 'n8n', 'sh', '-c', command);

const readLocals = async () => {
  if (!existsSync(LOCAL)) {
    console.warn('infra/n8n/local.json нема: заглушки лишаться як є (див. local.example.json).');
    return {};
  }
  return JSON.parse(await readFile(LOCAL, 'utf8'));
};

const readFiles = async () => {
  const names = (await readdir(WORKFLOWS)).filter((name) => name.endsWith('.json')).sort();
  return Promise.all(
    names.map(async (name) => ({
      name,
      workflow: JSON.parse(await readFile(join(WORKFLOWS, name), 'utf8')),
    })),
  );
};

const pretty = (workflow) => `${JSON.stringify(workflow, null, 2)}\n`;

async function exportWorkflows() {
  const locals = await readLocals();
  const tmp = await mkdtemp(join(tmpdir(), 'n8n-export-'));
  const remote = `/tmp/n8n-export-${randomBytes(6).toString('hex')}`;
  let raw;
  try {
    n8n('export:workflow', '--all', '--separate', '--pretty', `--output=${remote}`);
    docker('cp', `n8n:${remote}/.`, tmp);
    raw = await Promise.all(
      (await readdir(tmp))
        .filter((name) => name.endsWith('.json'))
        .map(async (name) => JSON.parse(await readFile(join(tmp, name), 'utf8'))),
    );
  } finally {
    // the raw export holds the real links: nowhere is it left
    try {
      inside(`rm -rf ${remote}`);
    } catch {
      // the container may be gone
    }
    await rm(tmp, { recursive: true, force: true });
  }

  const cleaned = raw.map((workflow) => sanitizeWorkflow(workflow, locals));
  const leaks = cleaned.flatMap((workflow) =>
    findLeaks(workflow).map((leak) => ({ workflow: workflow.name, ...leak })),
  );
  if (leaks.length) {
    console.error('Нічого не записано: у файлах лишилось те, чого не можна в git.');
    for (const leak of leaks) {
      console.error(`  «${leak.workflow}» ${leak.path}: ${leak.reason}`);
    }
    console.error('Додайте значення в infra/n8n/local.json (див. local.example.json) і запустіть знову.');
    process.exitCode = 1;
    return;
  }

  const existing = await readFiles();
  const used = new Set();
  const report = { updated: [], same: [], created: [] };
  for (const workflow of cleaned) {
    const old =
      existing.find((file) => !used.has(file.name) && file.workflow.id !== undefined && file.workflow.id === workflow.id) ??
      existing.find((file) => !used.has(file.name) && sameWorkflow(file.workflow, workflow));
    const name = old?.name ?? `${slug(workflow.name)}.json`;
    used.add(name);
    const text = pretty(workflow);
    const current = old ? await readFile(join(WORKFLOWS, name), 'utf8') : null;
    if (current === text) {
      report.same.push(name);
      continue;
    }
    await mkdir(WORKFLOWS, { recursive: true });
    await writeFile(join(WORKFLOWS, name), text);
    (current === null ? report.created : report.updated).push(name);
  }
  const gone = existing.filter((file) => !used.has(file.name)).map((file) => file.name);

  console.log(`Експортовано workflow: ${cleaned.length}`);
  console.log(`  нові: ${report.created.join(', ') || '—'}`);
  console.log(`  змінені: ${report.updated.join(', ') || '—'}`);
  console.log(`  без змін: ${report.same.length}`);
  if (gone.length) {
    console.log(`  є в git, але немає в n8n (не видалено): ${gone.join(', ')}`);
  }
  console.log('Перегляньте `git diff`: у git потрапляє лише те, що ви закомітите.');
}

async function importWorkflows(dryRun) {
  const locals = await readLocals();
  const files = await readFiles();
  const missing = new Set();
  const restored = files.map(({ name, workflow }) => {
    const result = restoreWorkflow(workflow, locals);
    result.missing.forEach((placeholder) => missing.add(placeholder));
    return { name, workflow: result.workflow };
  });
  for (const placeholder of [...missing].sort()) {
    console.warn(`Немає значення для ${placeholder}: вузол лишиться із заглушкою.`);
  }
  for (const { name, workflow } of restored) {
    if (workflow.id === undefined) {
      console.warn(`${name}: немає id, n8n створить новий workflow (дубль). Спершу зробіть npm run n8n:export.`);
    }
  }
  if (dryRun) {
    console.log(`Перевірено файлів: ${restored.length}. n8n не чіпано.`);
    return;
  }

  const tmp = await mkdtemp(join(tmpdir(), 'n8n-import-'));
  const remote = `/tmp/n8n-import-${randomBytes(6).toString('hex')}`;
  try {
    for (const { name, workflow } of restored) {
      await writeFile(join(tmp, name), pretty(workflow));
    }
    inside(`mkdir -p ${remote}`);
    docker('cp', `${tmp}/.`, `n8n:${remote}`);
    console.log(n8n('import:workflow', '--separate', `--input=${remote}`, '--activeState=fromJson'));
  } finally {
    try {
      inside(`rm -rf ${remote}`);
    } catch {
      // the container may be gone
    }
    // the folder holds the real links
    await rm(tmp, { recursive: true, force: true });
  }
  console.log('Підключення (credentials) в n8n створюються вручну; перевірте їх у вузлах.');
}

const [command, ...flags] = process.argv.slice(2);
try {
  if (command === 'export') await exportWorkflows();
  else if (command === 'import') await importWorkflows(flags.includes('--dry-run'));
  else {
    console.error('Використання: node infra/n8n/sync.mjs export | import [--dry-run]');
    process.exitCode = 2;
  }
} catch (error) {
  // the text of an error of docker may quote a path, never a value of a workflow
  console.error(`Помилка: ${error instanceof Error ? error.message.split('\n')[0] : 'невідома'}`);
  process.exitCode = 1;
}
