import { parseArgs } from 'node:util';
import { envSchema } from '../config/env.validation.js';
import { openReadonlyPrisma } from './compare-models.js';
import { ResetRefusedError, resetTickets } from './reset-tickets.js';

// TEL-5.6: node dist/scripts/reset-tickets-cli.js [--phone <12 digits>] [--apply]
// Without --apply it only prints the numbers (the database is opened read-only).
const { values } = parseArgs({
  options: {
    apply: { type: 'boolean', default: false },
    phone: { type: 'string' },
  },
  strict: true,
});

if (values.phone !== undefined && !/^\d{12}$/.test(values.phone)) {
  console.error('reset-tickets: --phone must be 12 digits');
  process.exit(1);
}

const { DB_PATH, BACKUP_KEEP } = envSchema
  .pick({ DB_PATH: true, BACKUP_KEEP: true })
  .parse(process.env);

const prisma = openReadonlyPrisma(DB_PATH);
try {
  await resetTickets({
    prisma,
    dbPath: DB_PATH,
    apply: values.apply,
    phone: values.phone,
    keep: BACKUP_KEEP,
    write: (line) => console.log(line),
  });
} catch (error) {
  console.error(
    // our own messages hold only numbers and paths
    error instanceof ResetRefusedError || error instanceof Error
      ? `reset-tickets: ${error.message}`
      : 'reset-tickets: failed',
  );
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
