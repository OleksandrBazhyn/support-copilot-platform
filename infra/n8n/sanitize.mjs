// D-87: what may go from n8n into git, and how the real values come back.
// Pure functions, no files and no Docker: tested in
// apps/call-journal/src/n8n-sync.spec.ts. The script is `sync.mjs`.

const PLACEHOLDER = /^REPLACE_WITH_[A-Z0-9_]+$/;
const SHEET_ID = /\/spreadsheets\/d\/([A-Za-z0-9_-]+)/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The id of a Google sheet in a link, or null. */
export const sheetIdOf = (text) => SHEET_ID.exec(text)?.[1] ?? null;

const isObject = (value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// a copy of the tree with every string passed through `fn(string, parent, key)`
const mapStrings = (value, fn, parent = null, key = '') => {
  if (typeof value === 'string') return fn(value, parent, key);
  if (Array.isArray(value)) {
    return value.map((item, index) => mapStrings(item, fn, value, index));
  }
  if (isObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, mapStrings(v, fn, value, k)]),
    );
  }
  return value;
};

/**
 * The workflow as it may lie in git: only the fields of the file format, no
 * ids of credentials, no pinned data, no instance, and every real value of
 * `locals` (placeholder → value) replaced by its placeholder.
 */
export function sanitizeWorkflow(workflow, locals) {
  const sheets = Object.entries(locals)
    .map(([placeholder, value]) => [placeholder, sheetIdOf(value)])
    .filter(([, id]) => id !== null);
  const plain = Object.entries(locals).filter(
    ([, value]) => sheetIdOf(value) === null,
  );

  const hide = (text) => {
    for (const [placeholder, id] of sheets) {
      if (text === id || (/^https?:\/\//.test(text) && sheetIdOf(text) === id)) {
        return placeholder;
      }
    }
    for (const [placeholder, value] of plain) {
      if (text === value) return placeholder;
    }
    // a value inside a longer text (a date in the code of a node); a short value
    // would hit words by chance, so only a value of 6 characters or more
    let inside = text;
    for (const [placeholder, value] of plain) {
      if (value.length >= 6) inside = inside.split(value).join(placeholder);
    }
    return inside;
  };

  const nodes = workflow.nodes.map((node) => {
    const copy = { ...node };
    if (isObject(node.credentials)) {
      copy.credentials = Object.fromEntries(
        Object.entries(node.credentials).map(([type, credential]) => [
          type,
          { name: credential.name },
        ]),
      );
    }
    return mapStrings(copy, hide);
  });

  const meta = isObject(workflow.meta)
    ? workflow.meta.templateCredsSetupCompleted === undefined
      ? {}
      : { templateCredsSetupCompleted: workflow.meta.templateCredsSetupCompleted }
    : undefined;

  const clean = {
    ...(workflow.id !== undefined && { id: workflow.id }),
    name: workflow.name,
    ...(workflow.active !== undefined && { active: workflow.active }),
    nodes,
    connections: workflow.connections,
    pinData: {},
    settings: mapStrings(workflow.settings ?? {}, hide),
    ...(meta !== undefined && { meta }),
    tags: [],
  };
  return clean;
}

/**
 * The workflow with the real values in place of the placeholders, for an
 * import into n8n. `missing`: placeholders that `locals` does not know; they
 * stay in the workflow.
 */
export function restoreWorkflow(workflow, locals) {
  const missing = new Set();
  const restored = mapStrings(workflow, (text, parent) => {
    if (PLACEHOLDER.test(text)) {
      const real = locals[text];
      if (real === undefined) {
        missing.add(text);
        return text;
      }
      // a node that takes the sheet by its id wants the id, not the link
      const id = sheetIdOf(real);
      if (id !== null && isObject(parent) && parent.mode === 'id') return id;
      return real;
    }
    // a placeholder inside a longer text (the code of a node)
    return text.replace(/REPLACE_WITH_[A-Z0-9_]+/g, (found) => {
      if (locals[found] === undefined) {
        missing.add(found);
        return found;
      }
      return locals[found];
    });
  });
  return { workflow: restored, missing: [...missing].sort() };
}

const hasGoogleLink = (text) =>
  /docs\.google\.com|\/spreadsheets\/d\//.test(text);
const hasPhone = (text) => /(?<!\d)380\d{9}(?!\d)/.test(text);
const hasEmail = (text) => /[\w.+-]+@[\w-]+\.[\w.-]+/.test(text);
const hasToken = (text) =>
  [...text.matchAll(/(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{32,}(?![A-Za-z0-9_-])/g)].some(
    // real keys have digits; a long word without them is a name or a class in markup
    ([match]) => /\d/.test(match) && !UUID.test(match) && !match.startsWith('REPLACE_WITH_'),
  );

const REASONS = [
  [hasGoogleLink, 'a Google spreadsheet link that is not in local.json'],
  [hasPhone, 'looks like a phone number'],
  [hasEmail, 'looks like an email address'],
  [hasToken, 'looks like a token or a key'],
];

/**
 * What must not go to git although `sanitizeWorkflow` has run. The answer has
 * the place in the workflow and the reason, never the value.
 */
export function findLeaks(workflow) {
  const leaks = [];
  const walk = (value, path) => {
    if (typeof value === 'string') {
      const found = REASONS.find(([test]) => test(value));
      if (found) leaks.push({ path, reason: found[1] });
    } else if (Array.isArray(value)) {
      value.forEach((item, index) => walk(item, `${path}[${index}]`));
    } else if (isObject(value)) {
      for (const [key, item] of Object.entries(value)) {
        if (key === 'instanceId') {
          leaks.push({ path: `${path}.${key}`, reason: 'n8n instance identifier' });
        } else {
          walk(item, path ? `${path}.${key}` : key);
        }
      }
    }
  };
  walk(workflow, '');

  workflow.nodes.forEach((node, index) => {
    const chat = node.parameters?.chatId;
    if (
      node.type === 'n8n-nodes-base.telegram' &&
      typeof chat === 'string' &&
      !chat.startsWith('REPLACE_WITH_') &&
      !chat.startsWith('=')
    ) {
      leaks.push({
        path: `nodes[${index}].parameters.chatId`,
        reason: 'Telegram chat is not a placeholder: add it to local.json',
      });
    }
    for (const [type, credential] of Object.entries(node.credentials ?? {})) {
      if (credential.id !== undefined) {
        leaks.push({
          path: `nodes[${index}].credentials.${type}.id`,
          reason: 'connection identifier',
        });
      }
    }
  });
  if (isObject(workflow.pinData) && Object.keys(workflow.pinData).length) {
    leaks.push({ path: 'pinData', reason: 'pinned execution data' });
  }
  return leaks;
}

/** Nearly the same nodes (by name): the export of a file that is already in git. */
export function sameWorkflow(a, b) {
  const first = new Set(a.nodes.map((node) => node.name));
  const second = new Set(b.nodes.map((node) => node.name));
  const both = [...first].filter((name) => second.has(name)).length;
  const all = new Set([...first, ...second]).size;
  return all > 0 && both / all >= 0.7;
}

const LETTERS = {
  а: 'a', б: 'b', в: 'v', г: 'h', ґ: 'g', д: 'd', е: 'e', є: 'ie', ж: 'zh',
  з: 'z', и: 'y', і: 'i', ї: 'i', й: 'i', к: 'k', л: 'l', м: 'm', н: 'n',
  о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts',
  ч: 'ch', ш: 'sh', щ: 'shch', ю: 'iu', я: 'ia',
};

/** A file name from a title: Latin letters, digits and hyphens. */
export function slug(title) {
  const text = [...title.toLowerCase()]
    .map((char) => (char === 'ь' || char === '\'' || char === 'ʼ' ? '' : (LETTERS[char] ?? char)))
    .join('')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return text || 'workflow';
}
