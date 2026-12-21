/*
  Warnings:

  - Added the required column `is_technical` to the `tickets` table without a default value. This is not possible if the table is not empty.
  - Added the required column `last_call_at` to the `tickets` table without a default value. This is not possible if the table is not empty.

*/
-- CreateTable
CREATE TABLE "ticket_products" (
    "ticket_id" INTEGER NOT NULL,
    "product_id" INTEGER NOT NULL,

    PRIMARY KEY ("ticket_id", "product_id"),
    CONSTRAINT "ticket_products_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "tickets" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ticket_products_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_tickets" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "contact" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'in_progress',
    "opened_at" DATETIME NOT NULL,
    "closed_at" DATETIME,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_call_at" DATETIME NOT NULL,
    "is_technical" BOOLEAN NOT NULL,
    "request_type_id" INTEGER,
    CONSTRAINT "tickets_request_type_id_fkey" FOREIGN KEY ("request_type_id") REFERENCES "request_types" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_tickets" ("closed_at", "contact", "created_at", "id", "opened_at", "status", "summary", "updated_at") SELECT "closed_at", "contact", "created_at", "id", "opened_at", "status", "summary", "updated_at" FROM "tickets";
DROP TABLE "tickets";
ALTER TABLE "new_tickets" RENAME TO "tickets";
CREATE INDEX "tickets_contact_last_call_at_idx" ON "tickets"("contact", "last_call_at");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
