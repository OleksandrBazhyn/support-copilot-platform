-- D-57: the request type "Помилка" is renamed to "Помилка ПЗ" (software
-- error), so that the name tells it apart for the LLM, which sees only names.
-- One UPDATE: `id` and the links from `tickets.request_type_id` stay.
UPDATE "request_types" SET "name" = 'Помилка ПЗ' WHERE "name" = 'Помилка';
