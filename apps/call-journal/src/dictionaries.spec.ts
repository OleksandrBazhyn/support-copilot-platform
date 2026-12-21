import {
  createTestDatabase,
  type TestDatabase,
} from '../test/support/test-database.js';
import { ANALYSIS_INSTRUCTIONS } from './processing/llm.prompt.js';

describe('product and request type dictionaries', () => {
  let db: TestDatabase;

  beforeEach(async () => {
    db = await createTestDatabase();
  });

  afterEach(async () => {
    await db.cleanup();
  });

  it('seeds exactly the 11 starting products with their groups (D-10)', async () => {
    const products = await db.prisma.product.findMany({
      orderBy: { id: 'asc' },
    });

    expect(products.map((p) => [p.name, p.group])).toEqual([
      ['Звітність', 'M.E.Doc'],
      ['Облік ПДВ', 'M.E.Doc'],
      ['Інтеграція', 'M.E.Doc'],
      ['Едо', 'M.E.Doc'],
      ['МСФЗ', 'M.E.Doc'],
      ['Акциз', 'M.E.Doc'],
      ['Зарплата', 'M.E.Doc'],
      ['КЕП', null],
      ['Сота', null],
      ['Кашалот', null],
      ['ПРРО', null],
    ]);
  });

  it('gives every starting product a non-empty description (D-10, D-27)', async () => {
    const products = await db.prisma.product.findMany();

    expect(products).toHaveLength(11);
    for (const product of products) {
      expect(product.description?.trim(), product.name).toBeTruthy();
    }
  });

  // the texts are working ones (D-27) and change by UPDATE; this only guards
  // the migration against descriptions put on the wrong product
  it.each([
    ['Звітність', 'подання'],
    ['Облік ПДВ', 'ПН'],
    ['Інтеграція', 'облікови'],
    ['Едо', 'документообіг'],
    ['МСФЗ', 'МСФЗ'],
    ['Акциз', 'акциз'],
    ['Зарплата', 'зарплат'],
    ['КЕП', 'підпис'],
    ['Сота', 'СОТА'],
    ['Кашалот', 'Cashalot'],
    ['ПРРО', 'ДПС'],
  ])('describes %s with its own subject (%s)', async (name, phrase) => {
    const product = await db.prisma.product.findUniqueOrThrow({
      where: { name },
    });

    expect(product.description).toContain(phrase);
  });

  it('seeds exactly the 7 starting request types (D-10)', async () => {
    const types = await db.prisma.requestType.findMany({
      orderBy: { id: 'asc' },
    });

    expect(types.map((t) => t.name)).toEqual([
      'Помилка ПЗ',
      'Встановлення/налаштування',
      'Консультація',
      'Видача/продовження КЕП',
      'Ліцензія/оплата',
      'Організаційне',
      'Інше',
    ]);
  });

  // the prompt names some types by hand (D-58, D-59): a rename must not leave it
  // pointing at a value that is no longer in the dictionary
  it.each([
    'Консультація',
    'Видача/продовження КЕП',
    'Організаційне',
    'Ліцензія/оплата',
  ])(
    'has the request type «%s» that the analysis prompt names',
    async (name) => {
      expect(ANALYSIS_INSTRUCTIONS).toContain(`«${name}»`);
      await expect(
        db.prisma.requestType.findUnique({ where: { name } }),
      ).resolves.not.toBeNull();
    },
  );

  it('rejects a product with an existing name', async () => {
    await expect(
      db.prisma.product.create({ data: { name: 'Звітність' } }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it('rejects a request type with an existing name', async () => {
    await expect(
      db.prisma.requestType.create({ data: { name: 'Помилка ПЗ' } }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it('renames a product with one UPDATE and keeps its id', async () => {
    const before = await db.prisma.product.findUniqueOrThrow({
      where: { name: 'Сота' },
    });

    await db.prisma.product.update({
      where: { id: before.id },
      data: { name: 'СОТА' },
    });

    await expect(
      db.prisma.product.findUniqueOrThrow({ where: { id: before.id } }),
    ).resolves.toMatchObject({ name: 'СОТА' });
  });
});
