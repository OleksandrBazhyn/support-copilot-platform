# call-journal

Журнал дзвінків техпідтримки. UniTalk надсилає вебхук `CALL_END`, застосунок
зберігає дзвінок у SQLite, а воркер у фоні розшифровує запис: через шлюз до Uspacy
(`apps/uspacy-gateway`), а коли той недоступний, через запасний Whisper (D-12).

- вимоги: [docs/requirements.md](docs/requirements.md)
- що є в коді (може відставати): [docs/project.md](docs/project.md)
- ухвалені рішення: [../../docs/decisions.md](../../docs/decisions.md)
- план: [../../docs/plan.md](../../docs/plan.md)

Усі команди нижче виконуються **з кореня репозиторію**.

## Налаштування

```bash
cp apps/call-journal/.env.example apps/call-journal/.env
```

Заповніть `.env`: усі змінні описані коментарями в
[.env.example](.env.example). Для обробки дзвінків потрібен ключ шлюзу
(`USPACY_GATEWAY_KEY`): шлюз налаштовується в
[../uspacy-gateway/README.md](../uspacy-gateway/README.md). Для нотаток потрібні
`OPENAI_API_KEY` і `OPENAI_MODEL`. Файл `.env` і папка `data/` не потрапляють у git.

## Щоденний запуск (без Whisper)

```bash
npm run compose -- up -d --build call-journal cloudflared uspacy-gateway
```

Піднімаються лише ці три сервіси: `whisper` і `n8n` у списку немає, тож
не стартують. Міграції застосовуються самі при старті контейнера; якщо є що
застосовувати, спершу робиться копія БД у `backups/` поруч із нею.

Перевірка:

```bash
curl http://127.0.0.1:3000/health
# {"status":"ok","db":"up","whisper":"disabled"}
```

Журнал: `npm run compose -- logs -f call-journal`.

## Із запасним Whisper

Whisper розшифровує, **лише** коли шлюз або Uspacy недоступні. Відхилений
ключ шлюзу, помилка входу шлюзу в Uspacy або зламаний формат відповіді не
перемикають: дзвінок чекає.
Тому за замовчуванням Whisper вимкнений, а сервіс не запускається.

1. У `.env` задайте `WHISPER_URL=http://whisper:8000`.
2. Запустіть сервіс (перший старт завантажує модель, це довго):
   ```bash
   npm run compose -- up -d --build whisper
   ```
3. Перестворіть `call-journal`, щоб він прочитав нову змінну:
   ```bash
   npm run compose -- up -d --force-recreate call-journal
   ```
4. У `/health` має бути `"whisper":"up"`.

Вимкнути: приберіть `WHISPER_URL` з `.env`, перестворіть `call-journal` і
зупиніть сервіс (`npm run compose -- stop whisper`). Whisper займає до 3 ГБ
пам'яті й 2 ядра (див. `infra/docker-compose.yaml`).

## `GET /health`

| Поле      | Значення                   | Коли                                           |
| --------- | -------------------------- | ---------------------------------------------- |
| `status`  | `ok` / `error`             | залежить **лише від БД**; `error` дає HTTP 503 |
| `db`      | `up` / `down`              | чи відповідає SQLite                           |
| `whisper` | `disabled` / `up` / `down` | `disabled`, якщо `WHISPER_URL` не задано       |

Стан Whisper на `status` не впливає: він запасний. Uspacy тут немає (D-26).
Маршрут не відкритий через тунель (назовні йде лише `/webhook/*`) і доступний
тільки з цього комп'ютера й з мережі compose.

## Розробка

```bash
npm run start:dev          # застосунок із перезапуском
npm test                   # unit-тести всіх workspace
npm run test:e2e
npm run lint
npm run build
```

`start:dev` **не застосовує міграції**. Для локальної БД:

```bash
npm run migrate:deploy -w call-journal
```

Не запускайте `migrate:dev` на справжніх даних: він може запропонувати скинути
БД. Тести працюють на тимчасових базах і справжньої не торкаються.

## Дані й безпека

- справжні телефони, транскрипції, записи й посилання на записи (саме
  посилання є секретом) не потрапляють у код, тести, документи, логи й git;
  у тестах лише вигадані фікстури на кшталт `380000000001`;
- резервні копії БД лежать у `backups/` поруч із файлом БД (той самий диск);
- вебхук приймається за адресою `/webhook/unitalk/<WEBHOOK_TOKEN>`.
