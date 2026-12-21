-- D-24: calls that became `done` before tickets existed (between TEL-4.2 and
-- TEL-5.5) go through the summarizing step again, so that each gets a ticket.
-- Calls without content (`has_content = 0`, D-23) stay `done`. The migration
-- runs once, so `done` calls without a ticket that appear later are not
-- touched. The transcripts stay: the call is not transcribed again.
UPDATE "calls"
SET
    "proc_status" = 'transcribed',
    "call_summary" = NULL,
    "is_technical" = NULL,
    "has_content" = NULL,
    "processed_at" = NULL,
    "attempts" = 0,
    "error" = NULL,
    "next_attempt_at" = NULL,
    "processing_started_at" = NULL
WHERE "proc_status" = 'done'
  AND "ticket_id" IS NULL
  AND ("has_content" IS NULL OR "has_content" <> 0);
