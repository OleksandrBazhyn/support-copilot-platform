# uspacy-gateway

Шлюз до Uspacy: єдина сесія з обліковим записом шлюзу, яку ділять усі
споживачі (`call-journal`, n8n, скрипти). Токена Uspacy споживачі не бачать,
кожен має власний ключ.

- ухвалені рішення (в тому числі контракт відповідей): [D-47, D-48, D-49, D-61](../../docs/decisions.md)
- план: [CRM-1a у plan.md](../../docs/plan.md)
- клієнт Uspacy: [packages/uspacy-client](../../packages/uspacy-client)

Усі команди нижче виконуються **з кореня репозиторію**.

## Що є зараз

- `POST /transcribe`: транскрипція за посиланням на запис (хост має бути в списку дозволених).
- `POST /companies-by-phone`: компанії клієнта за телефоном (D-61). Тіло `{ "phone": "380000000001" }` (12 цифр; телефон лише в тілі, не в URL). Відповідь `{ "companies": [{ "title": "...", "edrpou": "12345678" | null }], "source": "contact" | "company" | "lead" | "none" }`: спершу компанії контактів (з ЄДРПОУ), інакше компанії з пошуку (`source: company`, до 5; ЄДРПОУ з картки компанії, D-65) чи компанія ліда (`edrpou: null`). `edrpou` — лише код з 8, 10 або 12 цифр: шлюз очищає текстове поле Uspacy, решту відкидає (D-64).
- `GET /deals/created-count?date=YYYY-MM-DD`: скільки угод створено за київський день, у яких відповідальний — користувач `USPACY_OWNER_ID` (D-71). Відповідь `{ "date": "2026-12-22", "count": 3 }`; Uspacy питається лише про кількість (`meta.total`), угоди й клієнти шлюз не читає. Інша дата, час чи зайвий параметр дають `400 bad_request`.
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
