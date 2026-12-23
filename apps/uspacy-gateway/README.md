# uspacy-gateway

Шлюз до Uspacy: єдина сесія з обліковим записом шлюзу, яку ділять усі
споживачі (`call-journal`, n8n, скрипти). Токена Uspacy споживачі не бачать,
кожен має власний ключ.

- ухвалені рішення (в тому числі контракт відповідей): [D-47, D-48, D-49, D-61, D-74](../../docs/decisions.md)
- план: [CRM-1a у plan.md](../../docs/plan.md)
- клієнт Uspacy: [packages/uspacy-client](../../packages/uspacy-client)

Усі команди нижче виконуються **з кореня репозиторію**.

## Що є зараз

- `POST /transcribe`: транскрипція за посиланням на запис (хост має бути в списку дозволених).
- `POST /companies-by-phone`: компанії клієнта за телефоном (D-61). Тіло `{ "phone": "380000000001" }` (12 цифр; телефон лише в тілі, не в URL). Відповідь `{ "companies": [{ "title": "...", "edrpou": "12345678" | null }], "source": "contact" | "company" | "lead" | "none" }`: спершу компанії контактів (з ЄДРПОУ), інакше компанії з пошуку (`source: company`, до 5; ЄДРПОУ з картки компанії, D-65) чи компанії, прив'язані до першого ліда (`source: lead`, до 5; ЄДРПОУ з картки компанії, D-83); лише коли їх немає — назва компанії з поля ліда (`edrpou: null`). `edrpou` — лише код з 8, 10 або 12 цифр: шлюз очищає текстове поле Uspacy, решту відкидає (D-64).
- `GET /deals/created-count?date=YYYY-MM-DD`: скільки угод створено за київський день, у яких відповідальний — користувач `USPACY_OWNER_ID` (D-71). Відповідь `{ "date": "2026-12-22", "count": 3 }`; Uspacy питається лише про кількість (`meta.total`), угоди й клієнти шлюз не читає. Інша дата, час чи зайвий параметр дають `400 bad_request`.
- Записи CRM (D-74): `POST /entities/:kind`, `GET|PATCH|DELETE /entities/:kind/:id` (`kind` — `companies`, `contacts`, `leads`, `deals`); `GET /entities/companies/:id/deals`, `GET /entities/contacts/:id/leads`. Телефони в тілі як `["380000000001"]`, ЄДРПОУ як `edrpou`; зайве поле — `400`.
- Пошук (POST, дані лише в тілі): `POST /search/companies {"edrpou": "12345678"}`, `POST /search/contacts {"phone": "380000000001"}` або `{"email": "…"}`.
- Нотатки в картці: `POST /notes {entity, entity_id, message}`, `GET /notes?entity=&entity_id=`, `PATCH /notes/:id`, `DELETE /notes/:id`.
- Нотатка за реквізитами (D-76): `POST /notes/by-requisites {"edrpou"?, "phone"?, "message"}` пише нотатку в **кожну** знайдену картку: за телефоном — перший контакт, інакше перша компанія, інакше перший лід; за ЄДРПОУ — перша (найсвіжіша) компанія з точно цим кодом. Якщо це одна картка — нотатка одна. Відповідь: `{"result":"written"|"not_found","notes":[{"target":{"entity","id","by"},"note_id"}],"failed":[{"entity","id","by"}],"missing":["phone"|"edrpou"],"duplicates"?:{"edrpou","companies":[{"id","title"}]}}`. `missing` — реквізити, що не знайшли картку (інший реквізит усе одно пише); `duplicates` є лише коли компаній з цим кодом більше однієї. `POST /notes/resolve` називає картки (`targets`) і нічого не пише. `failed` — картки, куди запис не вдався, поки інша картка отримала нотатку (відповідь тоді 200, щоб повтор не записав першу нотатку вдруге; перепиши лише ці картки через `POST /notes`). Коли не вдався жоден запис — помилка Uspacy як є (503/502). `written` при непорожньому `missing` — не повний успіх: n8n має це перевіряти.
- Нотатка звернення: `POST /notes/sync {"edrpou"?, "phone"?, "message", "existing"?: [{"entity", "entity_id", "note_id"}]}` (D-80) — ті самі картки, що в `by-requisites`, але в картці, де звернення вже має нотатку (`existing`), нотатка **редагується** (стара дата береться з картки), інакше створюється; якщо старої вже немає в картці (видалили чи вона глибше за 100 останніх), створюється нова. Відповідь `{"result":"written"|"not_found","notes":[{"target","note_id","action":"created"|"updated"}],"failed":[…],"missing":[…],"duplicates"?}`; `failed` і помилка, коли не вдалось жодне, — як у `by-requisites`. Невдале редагування ніколи не стає другою нотаткою. `GET /notes` віддає ще й `date` (Unix-секунди) кожної нотатки.
- Товари й документи угоди: `GET /products`, `GET|POST /deals/:id/products` (ціна в копійках), `GET /documents/templates?funnel_id=`, `POST /documents {deal_id, template_id}`, `GET /documents/:id/files`, `DELETE /documents/:id`.
- Довідники: `GET /funnels/deals|leads`, `GET /requisites`, `GET /users`.
- `GET /health`: чи відповідає Uspacy шлюзу; без ключа.

Усе інше закрите ключем споживача (заголовок `x-api-key`). Коди й форма
відповідей описані в [D-49](../../docs/decisions.md); докладний опис маршрутів
з'явиться разом зі Swagger.

## Налаштування

```bash
cp apps/uspacy-gateway/.env.example apps/uspacy-gateway/.env
```

Заповніть `.env`, кожна змінна описана в [.env.example](.env.example). `USPACY_OWNER_ID` — числовий id вашого користувача в Uspacy (той, що стоїть у фільтрі «відповідальний» списку угод). Ключі
споживачів можна згенерувати так:

```bash
echo "GATEWAY_KEYS=call-journal:$(openssl rand -hex 32),n8n:$(openssl rand -hex 32)"
```

Без правильних змінних шлюз не стартує й називає, яких бракує. Файл `.env` не
потрапляє в git.

## Запуск

```bash
npm run compose -- up -d --build uspacy-gateway
curl -i http://127.0.0.1:3001/health   # 200 {"status":"ok"}
```

Порт відкритий лише для цього ПК (`127.0.0.1:3001`), а `call-journal` у мережі
compose бачить шлюз як `http://uspacy-gateway:3001`. Без Docker:
`npm run start:dev:gateway`.

Журнал: `npm run compose -- logs -f uspacy-gateway`. Зупинка:
`npm run compose -- stop uspacy-gateway` (якщо йде транскрипція, чекає її
завершення до 13 хвилин).

Новий споживач: додайте пару `ім'я:ключ` у `GATEWAY_KEYS` і перестворіть
контейнер: `npm run compose -- up -d --force-recreate uspacy-gateway`. Відкликати
ключ: видаліть пару й перестворіть контейнер.

## Тести

```bash
npm test
npm run test:e2e
npm run lint
npm run build
```

E2E-тести працюють на фейковому Uspacy (`test/support/fake-uspacy.ts`):
реальних запитів, облікових даних і записів у них немає.
