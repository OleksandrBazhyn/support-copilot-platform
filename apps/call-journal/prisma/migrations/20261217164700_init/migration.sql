-- CreateTable
CREATE TABLE "calls" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "unitalk_call_id" TEXT NOT NULL,
    "raw_payload" JSONB NOT NULL,
    "direction" TEXT,
    "phone" TEXT,
    "operator" TEXT,
    "transferred_to" TEXT,
    "started_at" DATETIME,
    "duration_sec" INTEGER,
    "received_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "proc_status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "processing_started_at" DATETIME,
    "next_attempt_at" DATETIME,
    "processed_at" DATETIME,
    "has_content" BOOLEAN,
    "is_technical" BOOLEAN,
    "call_summary" TEXT,
    "ticket_id" INTEGER,
    CONSTRAINT "calls_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "tickets" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "call_transcripts" (
    "call_id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "text" TEXT NOT NULL,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "call_transcripts_call_id_fkey" FOREIGN KEY ("call_id") REFERENCES "calls" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "tickets" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "contact" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'in_progress',
    "opened_at" DATETIME NOT NULL,
    "closed_at" DATETIME,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE UNIQUE INDEX "calls_unitalk_call_id_key" ON "calls"("unitalk_call_id");

-- CreateIndex
CREATE INDEX "calls_proc_status_next_attempt_at_idx" ON "calls"("proc_status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "calls_ticket_id_idx" ON "calls"("ticket_id");

-- CreateIndex
CREATE INDEX "tickets_contact_idx" ON "tickets"("contact");

