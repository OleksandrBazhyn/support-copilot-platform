import { MigrationInterface, QueryRunner } from 'typeorm';

export class Init1796378678113 implements MigrationInterface {
  name = 'Init1796378678113';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
            CREATE TABLE "request_manual_fields" (
                "request_id" integer NOT NULL,
                "field" varchar CHECK(
                    "field" IN (
                        'edrpou',
                        'summary',
                        'type',
                        'status',
                        'responsible',
                        'closed_at'
                    )
                ) NOT NULL,
                PRIMARY KEY ("request_id", "field")
            )
        `);
    await queryRunner.query(`
            CREATE TABLE "requests" (
                "id" integer PRIMARY KEY AUTOINCREMENT NOT NULL,
                "opened_at" date NOT NULL,
                "edrpou" text,
                "summary" text NOT NULL,
                "contact" text NOT NULL,
                "type" text,
                "responsible" text NOT NULL,
                "status" varchar CHECK(
                    "status" IN (
                        'В роботі',
                        'Поставлено задачу',
                        'Завершено',
                        'Неопрацьовано'
                    )
                ) NOT NULL DEFAULT ('В роботі'),
                "closed_at" date,
                "review_reason" text,
                "updated_at" datetime NOT NULL,
                "copied_at" datetime
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_f077f761ecb072288973be4e26" ON "requests" ("contact")
        `);
    await queryRunner.query(`
            CREATE TABLE "calls" (
                "id" integer PRIMARY KEY AUTOINCREMENT NOT NULL,
                "unitalk_call_id" text NOT NULL,
                "started_at" datetime NOT NULL,
                "phone" text NOT NULL,
                "transferred_to" text,
                "duration_sec" integer NOT NULL,
                "raw_payload" text NOT NULL,
                "proc_status" varchar CHECK(
                    "proc_status" IN ('pending', 'processing', 'done', 'skipped', 'failed')
                ) NOT NULL DEFAULT ('pending'),
                "attempts" integer NOT NULL DEFAULT (0),
                "error" text,
                "is_technical" boolean,
                "call_summary" text,
                "match_confidence" varchar CHECK("match_confidence" IN ('high', 'low')),
                "processed_at" datetime,
                "processing_started_at" datetime,
                "next_attempt_at" datetime,
                "request_id" integer,
                CONSTRAINT "UQ_2830c451a60e556defa5dfd655b" UNIQUE ("unitalk_call_id")
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_9a6dbf90297f0f1392947631e2" ON "calls" ("request_id")
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_4cbfdd99aa49df7551dd6fea48" ON "calls" ("proc_status", "next_attempt_at")
        `);
    await queryRunner.query(`
            CREATE TABLE "call_transcripts" (
                "call_id" integer PRIMARY KEY NOT NULL,
                "text" text NOT NULL,
                "created_at" datetime NOT NULL DEFAULT (datetime('now'))
            )
        `);
    await queryRunner.query(`
            CREATE TABLE "temporary_request_manual_fields" (
                "request_id" integer NOT NULL,
                "field" varchar CHECK(
                    "field" IN (
                        'edrpou',
                        'summary',
                        'type',
                        'status',
                        'responsible',
                        'closed_at'
                    )
                ) NOT NULL,
                CONSTRAINT "FK_ffbe337fc183400821df737567b" FOREIGN KEY ("request_id") REFERENCES "requests" ("id") ON DELETE CASCADE ON UPDATE NO ACTION,
                PRIMARY KEY ("request_id", "field")
            )
        `);
    await queryRunner.query(`
            INSERT INTO "temporary_request_manual_fields"("request_id", "field")
            SELECT "request_id",
                "field"
            FROM "request_manual_fields"
        `);
    await queryRunner.query(`
            DROP TABLE "request_manual_fields"
        `);
    await queryRunner.query(`
            ALTER TABLE "temporary_request_manual_fields"
                RENAME TO "request_manual_fields"
        `);
    await queryRunner.query(`
            DROP INDEX "IDX_9a6dbf90297f0f1392947631e2"
        `);
    await queryRunner.query(`
            DROP INDEX "IDX_4cbfdd99aa49df7551dd6fea48"
        `);
    await queryRunner.query(`
            CREATE TABLE "temporary_calls" (
                "id" integer PRIMARY KEY AUTOINCREMENT NOT NULL,
                "unitalk_call_id" text NOT NULL,
                "started_at" datetime NOT NULL,
                "phone" text NOT NULL,
                "transferred_to" text,
                "duration_sec" integer NOT NULL,
                "raw_payload" text NOT NULL,
                "proc_status" varchar CHECK(
                    "proc_status" IN ('pending', 'processing', 'done', 'skipped', 'failed')
                ) NOT NULL DEFAULT ('pending'),
                "attempts" integer NOT NULL DEFAULT (0),
                "error" text,
                "is_technical" boolean,
                "call_summary" text,
                "match_confidence" varchar CHECK("match_confidence" IN ('high', 'low')),
                "processed_at" datetime,
                "processing_started_at" datetime,
                "next_attempt_at" datetime,
                "request_id" integer,
                CONSTRAINT "UQ_2830c451a60e556defa5dfd655b" UNIQUE ("unitalk_call_id"),
                CONSTRAINT "FK_9a6dbf90297f0f1392947631e27" FOREIGN KEY ("request_id") REFERENCES "requests" ("id") ON DELETE
                SET NULL ON UPDATE NO ACTION
            )
        `);
    await queryRunner.query(`
            INSERT INTO "temporary_calls"(
                    "id",
                    "unitalk_call_id",
                    "started_at",
                    "phone",
                    "transferred_to",
                    "duration_sec",
                    "raw_payload",
                    "proc_status",
                    "attempts",
                    "error",
                    "is_technical",
                    "call_summary",
                    "match_confidence",
                    "processed_at",
                    "processing_started_at",
                    "next_attempt_at",
                    "request_id"
                )
            SELECT "id",
                "unitalk_call_id",
                "started_at",
                "phone",
                "transferred_to",
                "duration_sec",
                "raw_payload",
                "proc_status",
                "attempts",
                "error",
                "is_technical",
                "call_summary",
                "match_confidence",
                "processed_at",
                "processing_started_at",
                "next_attempt_at",
                "request_id"
            FROM "calls"
        `);
    await queryRunner.query(`
            DROP TABLE "calls"
        `);
    await queryRunner.query(`
            ALTER TABLE "temporary_calls"
                RENAME TO "calls"
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_9a6dbf90297f0f1392947631e2" ON "calls" ("request_id")
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_4cbfdd99aa49df7551dd6fea48" ON "calls" ("proc_status", "next_attempt_at")
        `);
    await queryRunner.query(`
            CREATE TABLE "temporary_call_transcripts" (
                "call_id" integer PRIMARY KEY NOT NULL,
                "text" text NOT NULL,
                "created_at" datetime NOT NULL DEFAULT (datetime('now')),
                CONSTRAINT "FK_71fb8f389b01b1fe6bf7db02b3f" FOREIGN KEY ("call_id") REFERENCES "calls" ("id") ON DELETE CASCADE ON UPDATE NO ACTION
            )
        `);
    await queryRunner.query(`
            INSERT INTO "temporary_call_transcripts"("call_id", "text", "created_at")
            SELECT "call_id",
                "text",
                "created_at"
            FROM "call_transcripts"
        `);
    await queryRunner.query(`
            DROP TABLE "call_transcripts"
        `);
    await queryRunner.query(`
            ALTER TABLE "temporary_call_transcripts"
                RENAME TO "call_transcripts"
        `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
            ALTER TABLE "call_transcripts"
                RENAME TO "temporary_call_transcripts"
        `);
    await queryRunner.query(`
            CREATE TABLE "call_transcripts" (
                "call_id" integer PRIMARY KEY NOT NULL,
                "text" text NOT NULL,
                "created_at" datetime NOT NULL DEFAULT (datetime('now'))
            )
        `);
    await queryRunner.query(`
            INSERT INTO "call_transcripts"("call_id", "text", "created_at")
            SELECT "call_id",
                "text",
                "created_at"
            FROM "temporary_call_transcripts"
        `);
    await queryRunner.query(`
            DROP TABLE "temporary_call_transcripts"
        `);
    await queryRunner.query(`
            DROP INDEX "IDX_4cbfdd99aa49df7551dd6fea48"
        `);
    await queryRunner.query(`
            DROP INDEX "IDX_9a6dbf90297f0f1392947631e2"
        `);
    await queryRunner.query(`
            ALTER TABLE "calls"
                RENAME TO "temporary_calls"
        `);
    await queryRunner.query(`
            CREATE TABLE "calls" (
                "id" integer PRIMARY KEY AUTOINCREMENT NOT NULL,
                "unitalk_call_id" text NOT NULL,
                "started_at" datetime NOT NULL,
                "phone" text NOT NULL,
                "transferred_to" text,
                "duration_sec" integer NOT NULL,
                "raw_payload" text NOT NULL,
                "proc_status" varchar CHECK(
                    "proc_status" IN ('pending', 'processing', 'done', 'skipped', 'failed')
                ) NOT NULL DEFAULT ('pending'),
                "attempts" integer NOT NULL DEFAULT (0),
                "error" text,
                "is_technical" boolean,
                "call_summary" text,
                "match_confidence" varchar CHECK("match_confidence" IN ('high', 'low')),
                "processed_at" datetime,
                "processing_started_at" datetime,
                "next_attempt_at" datetime,
                "request_id" integer,
                CONSTRAINT "UQ_2830c451a60e556defa5dfd655b" UNIQUE ("unitalk_call_id")
            )
        `);
    await queryRunner.query(`
            INSERT INTO "calls"(
                    "id",
                    "unitalk_call_id",
                    "started_at",
                    "phone",
                    "transferred_to",
                    "duration_sec",
                    "raw_payload",
                    "proc_status",
                    "attempts",
                    "error",
                    "is_technical",
                    "call_summary",
                    "match_confidence",
                    "processed_at",
                    "processing_started_at",
                    "next_attempt_at",
                    "request_id"
                )
            SELECT "id",
                "unitalk_call_id",
                "started_at",
                "phone",
                "transferred_to",
                "duration_sec",
                "raw_payload",
                "proc_status",
                "attempts",
                "error",
                "is_technical",
                "call_summary",
                "match_confidence",
                "processed_at",
                "processing_started_at",
                "next_attempt_at",
                "request_id"
            FROM "temporary_calls"
        `);
    await queryRunner.query(`
            DROP TABLE "temporary_calls"
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_4cbfdd99aa49df7551dd6fea48" ON "calls" ("proc_status", "next_attempt_at")
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_9a6dbf90297f0f1392947631e2" ON "calls" ("request_id")
        `);
    await queryRunner.query(`
            ALTER TABLE "request_manual_fields"
                RENAME TO "temporary_request_manual_fields"
        `);
    await queryRunner.query(`
            CREATE TABLE "request_manual_fields" (
                "request_id" integer NOT NULL,
                "field" varchar CHECK(
                    "field" IN (
                        'edrpou',
                        'summary',
                        'type',
                        'status',
                        'responsible',
                        'closed_at'
                    )
                ) NOT NULL,
                PRIMARY KEY ("request_id", "field")
            )
        `);
    await queryRunner.query(`
            INSERT INTO "request_manual_fields"("request_id", "field")
            SELECT "request_id",
                "field"
            FROM "temporary_request_manual_fields"
        `);
    await queryRunner.query(`
            DROP TABLE "temporary_request_manual_fields"
        `);
    await queryRunner.query(`
            DROP TABLE "call_transcripts"
        `);
    await queryRunner.query(`
            DROP INDEX "IDX_4cbfdd99aa49df7551dd6fea48"
        `);
    await queryRunner.query(`
            DROP INDEX "IDX_9a6dbf90297f0f1392947631e2"
        `);
    await queryRunner.query(`
            DROP TABLE "calls"
        `);
    await queryRunner.query(`
            DROP INDEX "IDX_f077f761ecb072288973be4e26"
        `);
    await queryRunner.query(`
            DROP TABLE "requests"
        `);
    await queryRunner.query(`
            DROP TABLE "request_manual_fields"
        `);
  }
}
