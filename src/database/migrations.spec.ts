import { DataSource } from 'typeorm';
import { migrations } from './migrations.js';

describe('AddCallDirection migration', () => {
  // anonymized fixtures only
  it('fills old calls and keeps their transcripts and status', async () => {
    const db = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      migrations: [migrations[0]],
    });
    await db.initialize();
    await db.runMigrations();

    const insert = (id: number, phone: string, call: object) =>
      db.query(
        `INSERT INTO calls (id, unitalk_call_id, started_at, phone, duration_sec, raw_payload, proc_status)
         VALUES (?, ?, '2026-01-15 08:00:00', ?, 5, ?, 'skipped')`,
        [id, String(id), phone, JSON.stringify({ call })],
      );
    await insert(1, '380000000001', {
      direction: 'IN',
      from: '380000000001',
      to: ['4550'],
    });
    await insert(2, '4550', {
      direction: 'OUT',
      from: '4550',
      to: ['380000000002'],
    });
    await db.query(
      `INSERT INTO call_transcripts (call_id, text) VALUES (1, 'x')`,
    );

    // apply the newer migrations to the database that already holds rows
    for (const Migration of migrations.slice(1)) {
      const runner = db.createQueryRunner();
      await new Migration().up(runner);
      await runner.release();
    }

    await expect(
      db.query(
        `SELECT phone, direction, operator, proc_status FROM calls ORDER BY id`,
      ),
    ).resolves.toEqual([
      {
        phone: '380000000001',
        direction: 'IN',
        operator: '4550',
        proc_status: 'skipped',
      },
      {
        phone: '380000000002',
        direction: 'OUT',
        operator: '4550',
        proc_status: 'skipped',
      },
    ]);
    await expect(
      db.query(`SELECT count(*) AS count FROM call_transcripts`),
    ).resolves.toEqual([{ count: 1 }]);

    await db.destroy();
  });
});
