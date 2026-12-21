-- CreateTable
CREATE TABLE "products" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "name" TEXT NOT NULL,
    "group" TEXT,
    "description" TEXT
);

-- CreateTable
CREATE TABLE "request_types" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "name" TEXT NOT NULL
);

-- CreateIndex
CREATE UNIQUE INDEX "products_name_key" ON "products"("name");

-- CreateIndex
CREATE UNIQUE INDEX "request_types_name_key" ON "request_types"("name");

-- Starting values (D-10, D-27). Descriptions go into the LLM prompt;
-- they are working text and are corrected later with a plain UPDATE.
INSERT INTO "products" ("name", "group", "description") VALUES
  ('Звітність', 'M.E.Doc', 'Звітність і її подання через M.E.Doc'),
  ('Облік ПДВ', 'M.E.Doc', 'ПН, РК, реєстр податкових документів у M.E.Doc'),
  ('Інтеграція', 'M.E.Doc', 'Інтеграція M.E.Doc з обліковими системами (офіційний модуль M.E.Doc)'),
  ('Едо', 'M.E.Doc', 'Електронний документообіг: акти, рахунки, помилки з контрагентами'),
  ('МСФЗ', 'M.E.Doc', 'Фінансова звітність за МСФЗ у M.E.Doc'),
  ('Акциз', 'M.E.Doc', 'Питання з акцизу в M.E.Doc'),
  ('Зарплата', 'M.E.Doc', 'Модуль «Зарплата» M.E.Doc: кадровий облік, нарахування зарплати, формування зарплатних звітів у модулі'),
  ('КЕП', NULL, 'Ключі електронного підпису: генерація, видача й продовження, носії (токени, хмарні ключі), помилки підпису й шифрування в будь-якій програмі'),
  ('Сота', NULL, 'Онлайн-сервіс СОТА для звітності й документообігу (окремо від M.E.Doc)'),
  ('Кашалот', NULL, 'Програма Cashalot (ПРРО): встановлення, робота каси, чеки, зміни, Z-звіти'),
  ('ПРРО', NULL, 'ПРРО загалом, коли мова не про роботу програми Cashalot: реєстрація ПРРО в ДПС, фіскальний номер, інші програми-каси');

INSERT INTO "request_types" ("name") VALUES
  ('Помилка'),
  ('Встановлення/налаштування'),
  ('Консультація'),
  ('Видача/продовження КЕП'),
  ('Ліцензія/оплата'),
  ('Організаційне'),
  ('Інше');
