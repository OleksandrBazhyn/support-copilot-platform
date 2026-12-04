import type { MigrationInterface, QueryRunner } from 'typeorm';

// hand-written: ADD COLUMN keeps the table, while the generated SQL would
// drop and recreate `calls`
export class AddCallDirection1796397908967 implements MigrationInterface {
  name = 'AddCallDirection1796397908967';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "calls" ADD COLUMN "direction" varchar CHECK("direction" IN ('IN','OUT'))`,
    );
    await queryRunner.query(`ALTER TABLE "calls" ADD COLUMN "operator" text`);

    // fill the calls received before these columns existed; their status is
    // left alone, so nothing gets queued by the upgrade
    await queryRunner.query(`
      UPDATE "calls" SET "direction" = json_extract("raw_payload", '$.call.direction')
      WHERE json_extract("raw_payload", '$.call.direction') IN ('IN', 'OUT')
    `);
    await queryRunner.query(`
      UPDATE "calls" SET "operator" = json_extract("raw_payload", '$.call.to[0]')
      WHERE "direction" = 'IN'
    `);
    // for outgoing calls `phone` held our own extension instead of the client
    await queryRunner.query(`
      UPDATE "calls" SET
        "operator" = json_extract("raw_payload", '$.call.from'),
        "phone" = COALESCE(json_extract("raw_payload", '$.call.to[0]'), "phone")
      WHERE "direction" = 'OUT'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "calls" DROP COLUMN "operator"`);
    await queryRunner.query(`ALTER TABLE "calls" DROP COLUMN "direction"`);
  }
}
