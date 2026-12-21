import { parseArgs } from 'node:util';
import { envSchema } from '../config/env.validation.js';
import { OpenAiLlmProvider } from '../processing/openai.llm.provider.js';
import { compareModels, openReadonlyPrisma } from './compare-models.js';

// TEL-4.3: node dist/scripts/compare-models-cli.js --models a,b [--limit 20]
// [--ids 5,9]. The output holds transcripts: it goes to the terminal only.
const { values } = parseArgs({
  options: {
    models: { type: 'string' },
    limit: { type: 'string', default: '20' },
    ids: { type: 'string' },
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

const models = [
  ...new Set((values.models ?? '').split(',').map((name) => name.trim())),
].filter(Boolean);
if (!models.length) {
  throw new Error('--models is required, e.g. --models model-a,model-b');
}
const [limit, ...extra] = numbers(values.limit, '--limit');
if (extra.length) throw new Error('--limit: expected one number');
// an empty --ids is a mistake, not "not set"
const ids = values.ids !== undefined ? numbers(values.ids, '--ids') : undefined;

const { DB_PATH, OPENAI_API_KEY } = envSchema
  .pick({ DB_PATH: true, OPENAI_API_KEY: true })
  .parse(process.env);
if (!OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is required');

const prisma = openReadonlyPrisma(DB_PATH);
try {
  await compareModels({
    prisma,
    models,
    limit: limit!,
    ids,
    createProvider: (model) =>
      new OpenAiLlmProvider({ key: OPENAI_API_KEY, model }),
    write: (line) => console.log(line),
  });
} finally {
  await prisma.$disconnect();
}
