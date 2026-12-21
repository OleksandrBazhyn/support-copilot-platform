import { parseArgs } from 'node:util';
import { envSchema } from '../config/env.validation.js';
import { OpenAiLlmProvider } from '../processing/openai.llm.provider.js';
import { analyzeCalls, parseRuns } from './analyze-calls.js';
import { openReadonlyPrisma } from './compare-models.js';

// TEL-5.6: node dist/scripts/analyze-calls-cli.js [--limit 20] [--ids 5,9]
// [--model X] [--runs 3] [--text]. Without --text the output holds no text of the calls.
const { values } = parseArgs({
  options: {
    model: { type: 'string' },
    limit: { type: 'string', default: '20' },
    ids: { type: 'string' },
    runs: { type: 'string', default: '1' },
    text: { type: 'boolean', default: false },
  },
  strict: true,
});

const numbers = (text: string, name: string): number[] =>
  text.split(',').map((item) => {
    const text = item.trim();
    // digits only: Number() would also take "0x10" and "1e3"
    const value = /^\d+$/.test(text) ? Number(text) : NaN;
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new Error(`${name}: expected positive integers, got "${item}"`);
    }
    return value;
  });

// an empty --ids is a mistake, not "not set"
const ids = values.ids !== undefined ? numbers(values.ids, '--ids') : undefined;
// --limit is ignored (and not checked) when --ids is given
let limit = 20;
if (ids === undefined) {
  const [value, ...extra] = numbers(values.limit, '--limit');
  if (extra.length) throw new Error('--limit: expected one number');
  limit = value!;
}

const runs = parseRuns(values.runs);

const { DB_PATH, OPENAI_API_KEY, OPENAI_MODEL } = envSchema
  .pick({ DB_PATH: true, OPENAI_API_KEY: true, OPENAI_MODEL: true })
  .parse(process.env);
if (!OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is required');
const model = values.model?.trim() || OPENAI_MODEL;
if (!model) throw new Error('--model or OPENAI_MODEL is required');

const prisma = openReadonlyPrisma(DB_PATH);
try {
  await analyzeCalls({
    prisma,
    model,
    limit,
    ids,
    provider: new OpenAiLlmProvider({ key: OPENAI_API_KEY, model }),
    runs,
    text: values.text,
    write: (line) => console.log(line),
  });
} finally {
  await prisma.$disconnect();
}
