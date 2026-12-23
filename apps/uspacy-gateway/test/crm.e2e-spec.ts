import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { UspacyClient } from '@support-copilot/uspacy-client';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { FIXTURE_KEYS } from './support/fixture-keys.js';
import { FakeUspacy, FIXTURE_JWT } from './support/fake-uspacy.js';

const KEY = FIXTURE_KEYS.n8n;
const PASSWORD = 'fixture-uspacy-password';
const SECRETS = [KEY, PASSWORD, FIXTURE_JWT];
const PHONE = '380000000001';

const reply = (body: unknown, status = 200) => ({
  status,
  body: body === '' ? '' : JSON.stringify(body),
});

describe('CRM routes (e2e, fake Uspacy)', () => {
  let app: NestExpressApplication;
  let uspacy: FakeUspacy;
  let logged: string[];

  const http = () => request(app.getHttpServer());
  const withKey = <T extends request.Test>(call: T): T =>
    call.set('x-api-key', KEY) as T;
  const bodyOf = (path: string, index = 0): unknown => {
    const text = uspacy.to(path)[index]?.body;
    return text ? JSON.parse(text) : undefined;
  };

  beforeEach(async () => {
    logged = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation((...args) => {
        logged.push(args.map(String).join(' '));
      });
    }
    uspacy = new FakeUspacy();
    const baseUrl = await uspacy.start();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(UspacyClient)
      .useValue(
        new UspacyClient({
          baseUrl,
          email: 'gateway@example.test',
          password: PASSWORD,
        }),
      )
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({
      bodyParser: false,
    });
    configureApp(app);
    await app.listen(0, '127.0.0.1');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
    await uspacy.stop();
    const text = logged.join('\n');
    for (const secret of SECRETS) expect(text).not.toContain(secret);
  });

  it.each([
    ['POST', '/entities/companies'],
    ['GET', '/entities/deals/1'],
    ['PATCH', '/entities/leads/1'],
    ['DELETE', '/entities/contacts/1'],
    ['POST', '/search/companies'],
    ['POST', '/search/contacts'],
    ['POST', '/notes'],
    ['GET', '/notes?entity=deals&entity_id=1'],
    ['POST', '/notes/by-requisites'],
    ['POST', '/notes/resolve'],
    ['POST', '/notes/sync'],
    ['PATCH', '/notes/1'],
    ['DELETE', '/notes/1'],
    ['GET', '/products'],
    ['GET', '/deals/1/products'],
    ['POST', '/deals/1/products'],
    ['GET', '/documents/templates?funnel_id=1'],
    ['POST', '/documents'],
    ['GET', '/documents/1/files'],
    ['DELETE', '/documents/1'],
    ['GET', '/funnels/deals'],
    ['GET', '/requisites'],
    ['GET', '/users'],
  ])(
    '%s %s answers 401 without a key and does not ask Uspacy',
    async (method, path) => {
      const response = await http()[method.toLowerCase() as 'get'](path);

      expect(response.status).toBe(401);
      expect(response.body).toEqual({ error: 'unauthorized' });
      expect(uspacy.requests).toHaveLength(0);
    },
  );

  describe('records', () => {
    it('creates a company: EDRPOU goes to the custom field, a phone becomes a typed list', async () => {
      uspacy.replies['/crm/v1/entities/companies'] = reply({
        id: 41,
        title: 'ТОВ Тест',
      });

      const response = await withKey(
        http()
          .post('/entities/companies')
          .send({
            title: 'ТОВ Тест',
            edrpou: '12345678',
            phone: [PHONE],
            owner: 7,
          }),
      );

      expect(response.status).toBe(201);
      expect(response.body).toMatchObject({ id: 41 });
      expect(bodyOf('/crm/v1/entities/companies')).toEqual({
        title: 'ТОВ Тест',
        uf_crm_1632905074: '12345678',
        phone: [{ type: 'WORK', value: PHONE, sort: '', id: '' }],
        owner: 7,
      });
    });

    it('creates a deal in a funnel with a budget in hryvnias', async () => {
      uspacy.replies['/crm/v1/entities/deals'] = reply({ id: 9 });

      const response = await withKey(
        http()
          .post('/entities/deals')
          .send({
            title: 'КЕП',
            funnel_id: 2,
            kanban_stage_id: 6,
            companies: [41],
            contacts: [5],
            amount_of_the_deal: { currency: 'UAH', value: 1068 },
          }),
      );

      expect(response.status).toBe(201);
      expect(bodyOf('/crm/v1/entities/deals')).toMatchObject({
        funnel_id: 2,
        kanban_stage_id: 6,
        companies: [41],
        amount_of_the_deal: { currency: 'UAH', value: 1068 },
      });
    });

    it('treats a delete answered with a JSON body as done', async () => {
      uspacy.replies['/crm/v1/entities/deals/4'] = reply({ success: true });

      const response = await withKey(http().delete('/entities/deals/4'));

      expect(response.status).toBe(204);
    });

    it('reads, edits and deletes a record by kind and id', async () => {
      uspacy.replies['/crm/v1/entities/leads/3'] = reply({
        id: 3,
        title: 'Лід',
      });

      const read = await withKey(http().get('/entities/leads/3'));
      const edit = await withKey(
        http().patch('/entities/leads/3').send({ kanban_stage_id: 4 }),
      );
      uspacy.replies['/crm/v1/entities/leads/3'] = reply('', 204);
      const gone = await withKey(http().delete('/entities/leads/3'));

      expect(read.body).toMatchObject({ id: 3, title: 'Лід' });
      expect(edit.status).toBe(200);
      expect(
        uspacy.to('/crm/v1/entities/leads/3').map((r) => r.method),
      ).toEqual(['GET', 'PATCH', 'DELETE']);
      expect(gone.status).toBe(204);
    });

    it.each([
      ['an unknown kind', '/entities/orders', { title: 'x' }],
      ['an unknown field', '/entities/companies', { title: 'x', evil: 1 }],
      ['a title missing', '/entities/companies', { owner: 7 }],
      ['a short phone', '/entities/contacts', { title: 'x', phone: ['0501'] }],
      ['a bad EDRPOU', '/entities/companies', { title: 'x', edrpou: '123' }],
    ])(
      'answers 400 for %s without asking Uspacy',
      async (_name, path, body) => {
        const response = await withKey(http().post(path).send(body));

        expect(response.status).toBe(400);
        expect(response.body).toEqual({ error: 'bad_request' });
        expect(uspacy.requests).toHaveLength(0);
      },
    );

    it('answers 400 for an empty edit and for a bad id', async () => {
      const empty = await withKey(http().patch('/entities/deals/3').send({}));
      const id = await withKey(http().get('/entities/deals/abc'));

      expect(empty.status).toBe(400);
      expect(id.status).toBe(400);
      expect(uspacy.requests).toHaveLength(0);
    });

    it('lists the deals of a company and the leads of a contact', async () => {
      uspacy.replies['/crm/v1/entities/companies/5/related/deals/'] = reply({
        data: [{ id: 1 }],
      });
      uspacy.replies['/crm/v1/entities/contacts/6/related/leads/'] = reply({
        data: [{ id: 2 }],
      });

      const deals = await withKey(http().get('/entities/companies/5/deals'));
      const leads = await withKey(http().get('/entities/contacts/6/leads'));

      expect(deals.body).toEqual({ data: [{ id: 1 }] });
      expect(leads.body).toEqual({ data: [{ id: 2 }] });
    });
  });

  describe('search', () => {
    it('finds a company by the whole code, not by a substring', async () => {
      uspacy.replies['/crm/v1/entities/companies/'] = reply({
        data: [
          { id: 1, title: 'Точна', owner: 7, uf_crm_1632905074: '12345678' },
          {
            id: 2,
            title: 'Довший код',
            owner: 7,
            uf_crm_1632905074: '1234567890',
          },
          {
            id: 3,
            title: 'Брудне поле',
            owner: 7,
            uf_crm_1632905074: '<span>12345678</span>',
          },
        ],
      });

      const response = await withKey(
        http().post('/search/companies').send({ edrpou: '12345678' }),
      );

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        companies: [
          { id: 1, title: 'Точна', edrpou: '12345678', owner: 7 },
          { id: 3, title: 'Брудне поле', edrpou: '12345678', owner: 7 },
        ],
      });
      const [asked] = uspacy.to('/crm/v1/entities/companies/');
      const q = new URL(asked!.url!, 'http://x').searchParams;
      expect(q.get('filters[filters][0][values]')).toBe('12345678');
    });

    it('finds contacts by phone and by e-mail, returning no phone or e-mail', async () => {
      uspacy.replies['/crm/v1/entities/contacts'] = reply({
        data: [
          {
            id: 5,
            title: 'Контакт',
            owner: 7,
            phone: [{ value: PHONE }],
            email: '',
          },
        ],
      });

      const byPhone = await withKey(
        http().post('/search/contacts').send({ phone: PHONE }),
      );
      const byEmail = await withKey(
        http().post('/search/contacts').send({ email: 'a@example.test' }),
      );

      expect(byPhone.body).toEqual({
        contacts: [{ id: 5, title: 'Контакт', owner: 7 }],
      });
      expect(byPhone.text).not.toContain(PHONE);
      expect(byEmail.status).toBe(200);
      const q = (i: number) =>
        new URL(uspacy.to('/crm/v1/entities/contacts')[i]!.url!, 'http://x')
          .searchParams;
      expect(q(0).get('phone[0]')).toBe(PHONE);
      expect(q(1).get('email[0]')).toBe('a@example.test');
    });

    it.each([
      ['/search/companies', { edrpou: '1' }],
      ['/search/companies', {}],
      ['/search/contacts', { phone: '0501234567' }],
      ['/search/contacts', { phone: PHONE, email: 'a@example.test' }],
    ])('answers 400 for a bad search body on %s', async (path, body) => {
      const response = await withKey(http().post(path).send(body));

      expect(response.status).toBe(400);
      expect(uspacy.requests).toHaveLength(0);
    });
  });

  describe('notes', () => {
    it.each([
      ['companies', 'company'],
      ['contacts', 'contact'],
      ['leads', 'lead'],
      ['deals', 'deal'],
    ] as const)('writes a note into a %s card', async (kind, type) => {
      uspacy.replies[`/crm/v1/entities/${kind}/8`] = reply({
        id: 8,
        title: 'Картка',
      });
      uspacy.replies['/comments/v1/comments/'] = reply({
        id: 77,
        message: 'Текст',
      });

      const response = await withKey(
        http()
          .post('/notes')
          .send({ entity: kind, entity_id: 8, message: 'Текст' }),
      );

      expect(response.status).toBe(201);
      expect(response.body).toEqual({ id: 77 });
      expect(bodyOf('/comments/v1/comments/')).toMatchObject({
        entityType: type,
        entityId: 8,
        message: 'Текст',
        rootParent: {
          type: 'entity_crm',
          service: 'crm',
          table_name: kind,
          data: { id: 8, title: 'Картка' },
        },
      });
    });

    it('edits a note as its author, the gateway user, with the given date', async () => {
      uspacy.replies['/crm/v1/entities/companies/8'] = reply({
        id: 8,
        title: 'Картка',
      });
      uspacy.replies['/comments/v1/comments/77'] = reply({ id: 77 });

      const response = await withKey(
        http().patch('/notes/77').send({
          entity: 'companies',
          entity_id: 8,
          message: 'Нове',
          date: 1_700_000_000,
        }),
      );

      expect(response.status).toBe(200);
      expect(bodyOf('/comments/v1/comments/77')).toMatchObject({
        id: 77,
        authorId: 7,
        date: 1_700_000_000,
        activityType: 'note',
        message: 'Нове',
        entityType: 'company',
      });
    });

    it('lists the notes of a card and deletes one', async () => {
      uspacy.replies['/comments/v1/comments'] = reply({
        data: [{ id: 1, message: 'Перша', authorId: 7 }],
      });
      const list = await withKey(
        http().get('/notes?entity=companies&entity_id=8'),
      );
      uspacy.replies['/comments/v1/comments/1'] = reply('', 204);
      const gone = await withKey(http().delete('/notes/1'));

      expect(list.body).toEqual({
        notes: [{ id: 1, message: 'Перша', date: null }],
      });
      const q = new URL(uspacy.to('/comments/v1/comments')[0]!.url!, 'http://x')
        .searchParams;
      expect(q.get('entityType')).toBe('company');
      expect(gone.status).toBe(204);
    });

    it('answers 400 for an edit without the stored date', async () => {
      const response = await withKey(
        http()
          .patch('/notes/77')
          .send({ entity: 'companies', entity_id: 8, message: 'x' }),
      );

      expect(response.status).toBe(400);
      expect(uspacy.requests).toHaveLength(0);
    });

    it.each([
      ['an unknown entity', { entity: 'orders', entity_id: 1, message: 'x' }],
      ['an empty message', { entity: 'deals', entity_id: 1, message: '' }],
      [
        'an unknown field',
        { entity: 'deals', entity_id: 1, message: 'x', author: 1 },
      ],
    ])('answers 400 for %s', async (_name, body) => {
      const response = await withKey(http().post('/notes').send(body));

      expect(response.status).toBe(400);
      expect(uspacy.requests).toHaveLength(0);
    });
  });

  describe('a note by EDRPOU or phone', () => {
    const SEARCH = '/search/v1/search';
    const COMPANIES = '/crm/v1/entities/companies/';
    const COMMENTS = '/comments/v1/comments/';
    const found = (groups: Record<string, number[]>) =>
      reply({
        data: Object.fromEntries(
          Object.entries(groups).map(([name, ids]) => [
            name,
            ids.map((id) => ({ id, title: 'x' })),
          ]),
        ),
      });
    const withCode = (...rows: [number, string][]) =>
      reply({
        data: rows.map(([id, code]) => ({
          id,
          title: 'x',
          uf_crm_1632905074: code,
        })),
      });
    const send = (body: object, route = 'by-requisites') =>
      withKey(http().post(`/notes/${route}`).send(body));
    const written = () => uspacy.to(COMMENTS);

    beforeEach(() => {
      uspacy.replies[COMMENTS] = reply({ id: 90 });
      for (const [kind, id] of [
        ['companies', 41],
        ['contacts', 5],
        ['leads', 8],
      ] as const) {
        uspacy.replies[`/crm/v1/entities/${kind}/${id}`] = reply({
          id,
          title: 'Картка',
        });
      }
    });

    it('writes into the company with exactly this EDRPOU', async () => {
      uspacy.replies[COMPANIES] = withCode(
        [41, '12345678'],
        [42, '1234567890'],
      );

      const response = await send({ edrpou: '12345678', message: 'Розмова' });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        result: 'written',
        notes: [
          {
            target: { entity: 'companies', id: 41, by: 'edrpou' },
            note_id: 90,
          },
        ],
        failed: [],
        missing: [],
      });
      expect(bodyOf(COMMENTS)).toMatchObject({
        entityType: 'company',
        entityId: 41,
        message: 'Розмова',
      });
      expect(uspacy.to(SEARCH)).toHaveLength(0);
    });

    it('takes the first company when several have the same code and reports them', async () => {
      uspacy.replies[COMPANIES] = withCode([41, '12345678'], [42, '12345678']);

      const response = await send({ edrpou: '12345678', message: 'x' });

      expect(response.body).toMatchObject({
        result: 'written',
        notes: [{ target: { entity: 'companies', id: 41 } }],
        duplicates: {
          edrpou: '12345678',
          companies: [
            { id: 41, title: 'x' },
            { id: 42, title: 'x' },
          ],
        },
      });
      expect(written()).toHaveLength(1);
      expect(bodyOf(COMMENTS)).toMatchObject({ entityId: 41 });
    });

    it('has no duplicates field for one company', async () => {
      uspacy.replies[COMPANIES] = withCode([41, '12345678']);

      const response = await send({ edrpou: '12345678', message: 'x' });

      expect(response.body).not.toHaveProperty('duplicates');
    });

    it('writes into the first contact of the phone, not asking for companies', async () => {
      uspacy.replies[SEARCH] = found({
        contacts: [5, 6],
        companies: [41],
        leads: [8],
      });

      const response = await send({ phone: PHONE, message: 'x' });

      expect(response.body).toEqual({
        result: 'written',
        notes: [
          { target: { entity: 'contacts', id: 5, by: 'phone' }, note_id: 90 },
        ],
        failed: [],
        missing: [],
      });
      expect(bodyOf(COMMENTS)).toMatchObject({
        entityType: 'contact',
        entityId: 5,
      });
      expect(written()).toHaveLength(1);
    });

    it('takes the first contact however many the phone has', async () => {
      uspacy.replies[SEARCH] = found({ contacts: [5, 6, 7, 8, 9] });

      const response = await send({ phone: PHONE, message: 'x' });

      expect(response.body).toMatchObject({
        result: 'written',
        notes: [{ target: { entity: 'contacts', id: 5 } }],
      });
    });

    it('writes into the first company when the phone has no contact', async () => {
      uspacy.replies[SEARCH] = found({ companies: [41, 43], leads: [8] });

      const response = await send({ phone: PHONE, message: 'x' });

      expect(response.body).toMatchObject({
        notes: [{ target: { entity: 'companies', id: 41 } }],
      });
      expect(bodyOf(COMMENTS)).toMatchObject({ entityType: 'company' });
    });

    it('writes into the lead when the phone belongs only to a lead', async () => {
      uspacy.replies[SEARCH] = found({ leads: [8, 9] });

      const response = await send({ phone: PHONE, message: 'x' });

      expect(response.body).toMatchObject({
        notes: [{ target: { entity: 'leads', id: 8 } }],
      });
    });

    it('writes into both cards when the phone and the code find different ones', async () => {
      uspacy.replies[SEARCH] = found({ contacts: [5] });
      uspacy.replies[COMPANIES] = withCode([41, '12345678']);

      const response = await send({
        edrpou: '12345678',
        phone: PHONE,
        message: 'x',
      });

      expect(response.body).toEqual({
        result: 'written',
        notes: [
          { target: { entity: 'contacts', id: 5, by: 'phone' }, note_id: 90 },
          {
            target: { entity: 'companies', id: 41, by: 'edrpou' },
            note_id: 90,
          },
        ],
        failed: [],
        missing: [],
      });
      expect(written()).toHaveLength(2);
    });

    it('keeps the first note and lists the card that failed, instead of an error a retry would repeat', async () => {
      uspacy.replies[SEARCH] = found({ contacts: [5] });
      uspacy.replies[COMPANIES] = withCode([41, '12345678']);
      uspacy.replies['/crm/v1/entities/companies/41'] = {
        status: 500,
        body: '{}',
      };

      const response = await send({
        edrpou: '12345678',
        phone: PHONE,
        message: 'x',
      });

      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({
        result: 'written',
        notes: [{ target: { entity: 'contacts', id: 5 }, note_id: 90 }],
        failed: [{ entity: 'companies', id: 41, by: 'edrpou' }],
      });
    });

    it('answers the error of Uspacy when no card got its note', async () => {
      uspacy.replies[SEARCH] = found({ contacts: [5] });
      uspacy.replies['/crm/v1/entities/contacts/5'] = {
        status: 500,
        body: '{}',
      };

      const response = await send({ phone: PHONE, message: 'x' });

      expect(response.status).toBe(503);
      expect(response.body).toEqual({ error: 'uspacy_unavailable' });
    });

    it('writes once when the phone and the code find the same company', async () => {
      uspacy.replies[SEARCH] = found({ companies: [41] });
      uspacy.replies[COMPANIES] = withCode([41, '12345678']);

      const response = await send({
        edrpou: '12345678',
        phone: PHONE,
        message: 'x',
      });

      expect(response.body).toMatchObject({
        notes: [{ target: { entity: 'companies', id: 41, by: 'phone' } }],
      });
      expect(written()).toHaveLength(1);
    });

    it('still writes by the phone when no company has the code, and says so', async () => {
      uspacy.replies[SEARCH] = found({ contacts: [5] });
      uspacy.replies[COMPANIES] = withCode([42, '1234567890']);

      const response = await send({
        edrpou: '12345678',
        phone: PHONE,
        message: 'x',
      });

      expect(response.body).toMatchObject({
        result: 'written',
        notes: [{ target: { entity: 'contacts', id: 5 } }],
        missing: ['edrpou'],
      });
    });

    it('still writes into the company when the phone has no card yet, and says so', async () => {
      uspacy.replies[SEARCH] = found({});
      uspacy.replies[COMPANIES] = withCode([41, '12345678']);

      const response = await send({
        edrpou: '12345678',
        phone: PHONE,
        message: 'x',
      });

      expect(response.body).toMatchObject({
        result: 'written',
        notes: [{ target: { entity: 'companies', id: 41 } }],
        missing: ['phone'],
      });
    });

    it('answers not_found and writes nothing when nothing matches', async () => {
      uspacy.replies[SEARCH] = found({});
      uspacy.replies[COMPANIES] = withCode();

      const response = await send({
        edrpou: '12345678',
        phone: PHONE,
        message: 'x',
      });

      expect(response.body).toEqual({
        result: 'not_found',
        notes: [],
        failed: [],
        missing: ['phone', 'edrpou'],
      });
      expect(written()).toHaveLength(0);
    });

    it('resolve names the cards without writing', async () => {
      uspacy.replies[SEARCH] = found({ contacts: [5] });
      uspacy.replies[COMPANIES] = withCode([41, '12345678'], [42, '12345678']);

      const response = await send(
        { phone: PHONE, edrpou: '12345678' },
        'resolve',
      );

      expect(response.body).toEqual({
        result: 'found',
        targets: [
          { entity: 'contacts', id: 5, by: 'phone' },
          { entity: 'companies', id: 41, by: 'edrpou' },
        ],
        missing: [],
        duplicates: {
          edrpou: '12345678',
          companies: [
            { id: 41, title: 'x' },
            { id: 42, title: 'x' },
          ],
        },
      });
      expect(written()).toHaveLength(0);
    });

    describe('sync: create or edit the note of each card (D-80)', () => {
      const LIST = '/comments/v1/comments';
      const sync = (body: object) => send({ message: 'Нове', ...body }, 'sync');
      const contactNote = {
        entity: 'contacts',
        entity_id: 5,
        note_id: 90,
      };

      it('creates a note in each card when there are none yet', async () => {
        uspacy.replies[SEARCH] = found({ contacts: [5] });
        uspacy.replies[COMPANIES] = withCode([41, '12345678']);

        const response = await sync({ edrpou: '12345678', phone: PHONE });

        expect(response.status).toBe(200);
        expect(response.body).toEqual({
          result: 'written',
          notes: [
            {
              target: { entity: 'contacts', id: 5, by: 'phone' },
              note_id: 90,
              action: 'created',
            },
            {
              target: { entity: 'companies', id: 41, by: 'edrpou' },
              note_id: 90,
              action: 'created',
            },
          ],
          failed: [],
          missing: [],
        });
        expect(written()).toHaveLength(2);
      });

      it('edits a note it wrote before, with its stored date, and writes no new one', async () => {
        uspacy.replies[SEARCH] = found({ contacts: [5] });
        uspacy.replies[LIST] = reply({
          data: [{ id: 90, message: 'Старе', date: 1_700_000_000 }],
        });
        uspacy.replies[`${COMMENTS}90`] = reply({ id: 90 });

        const response = await sync({ phone: PHONE, existing: [contactNote] });

        expect(response.body).toMatchObject({
          result: 'written',
          notes: [
            {
              target: { entity: 'contacts', id: 5 },
              note_id: 90,
              action: 'updated',
            },
          ],
          failed: [],
        });
        expect(bodyOf(`${COMMENTS}90`)).toMatchObject({
          id: 90,
          date: 1_700_000_000,
          message: 'Нове',
          entityType: 'contact',
        });
        expect(written()).toHaveLength(0);
      });

      it('creates a new note when the old one is no longer in the card', async () => {
        uspacy.replies[SEARCH] = found({ contacts: [5] });
        uspacy.replies[LIST] = reply({ data: [] });

        const response = await sync({
          phone: PHONE,
          existing: [{ ...contactNote, note_id: 55 }],
        });

        expect(response.body).toMatchObject({
          notes: [{ note_id: 90, action: 'created' }],
        });
        expect(written()).toHaveLength(1);
      });

      it('does not create a second note when the stored one has no date', async () => {
        uspacy.replies[SEARCH] = found({ contacts: [5] });
        uspacy.replies[COMPANIES] = withCode([41, '12345678']);
        uspacy.replies[LIST] = reply({ data: [{ id: 90, message: 'Старе' }] });

        const response = await sync({
          edrpou: '12345678',
          phone: PHONE,
          existing: [contactNote],
        });

        expect(response.body).toMatchObject({
          notes: [
            { target: { entity: 'companies', id: 41 }, action: 'created' },
          ],
          failed: [{ entity: 'contacts', id: 5 }],
        });
        expect(written()).toHaveLength(1);
      });

      it('edits one card and creates in the other', async () => {
        uspacy.replies[SEARCH] = found({ contacts: [5] });
        uspacy.replies[COMPANIES] = withCode([41, '12345678']);
        uspacy.replies[LIST] = reply({
          data: [{ id: 90, message: 'Старе', date: 1_700_000_000 }],
        });
        uspacy.replies[`${COMMENTS}90`] = reply({ id: 90 });
        uspacy.replies[COMMENTS] = reply({ id: 91 });

        const response = await sync({
          edrpou: '12345678',
          phone: PHONE,
          existing: [contactNote],
        });

        expect(response.body.notes).toMatchObject([
          { target: { id: 5 }, note_id: 90, action: 'updated' },
          { target: { id: 41 }, note_id: 91, action: 'created' },
        ]);
      });

      it('keeps what was written and lists the card that failed', async () => {
        uspacy.replies[SEARCH] = found({ contacts: [5] });
        uspacy.replies[COMPANIES] = withCode([41, '12345678']);
        uspacy.replies['/crm/v1/entities/companies/41'] = {
          status: 500,
          body: '{}',
        };

        const response = await sync({ edrpou: '12345678', phone: PHONE });

        expect(response.status).toBe(200);
        expect(response.body).toMatchObject({
          result: 'written',
          notes: [{ target: { id: 5 } }],
          failed: [{ entity: 'companies', id: 41, by: 'edrpou' }],
        });
      });

      it('answers the error of Uspacy when no card got its note', async () => {
        uspacy.replies[SEARCH] = found({ contacts: [5] });
        uspacy.replies['/crm/v1/entities/contacts/5'] = {
          status: 500,
          body: '{}',
        };

        const response = await sync({ phone: PHONE });

        expect(response.status).toBe(503);
      });

      it('answers not_found and writes nothing when no card is found', async () => {
        uspacy.replies[SEARCH] = found({});

        const response = await sync({ phone: PHONE });

        expect(response.body).toEqual({
          result: 'not_found',
          notes: [],
          failed: [],
          missing: ['phone'],
        });
        expect(written()).toHaveLength(0);
      });

      it.each([
        [
          'an unknown card type',
          { existing: [{ ...contactNote, entity: 'x' }] },
        ],
        ['a zero note id', { existing: [{ ...contactNote, note_id: 0 }] }],
        ['an unknown field', { existing: [{ ...contactNote, date: 1 }] }],
        ['no requisite', { phone: undefined }],
      ])('answers 400 for %s', async (_name, extra) => {
        const response = await sync({ phone: PHONE, ...extra });

        expect(response.status).toBe(400);
        expect(uspacy.requests).toHaveLength(0);
      });
    });

    it.each([
      ['nothing to look by', { message: 'x' }],
      ['a short phone', { phone: '0501', message: 'x' }],
      ['a short code', { edrpou: '123', message: 'x' }],
      ['no message', { phone: PHONE }],
      ['an unknown field', { phone: PHONE, message: 'x', entity: 'deals' }],
    ])('answers 400 for %s', async (_name, body) => {
      const response = await send(body);

      expect(response.status).toBe(400);
      expect(uspacy.requests).toHaveLength(0);
    });
  });

  describe('goods of a deal and documents', () => {
    it('adds the items to the list one by one and sets the total', async () => {
      uspacy.replies['/crm/v1/static/entity-product-lists'] = reply({
        id: 3,
        amount_total: 1000,
        list_products: [],
      });
      uspacy.replies['/crm/v1/static/products/40'] = reply({
        id: 40,
        title: 'КЕП 2 роки',
        measurement_unit: { abbr: 'шт' },
        prices: [
          { price: 5340, currency: 'UAH', price_type_id: 1, tax_rate: 0 },
        ],
      });
      uspacy.replies['/crm/v1/static/list-products'] = reply({ id: 1 });
      uspacy.replies['/crm/v1/static/entity-product-lists/3'] = reply({
        id: 3,
      });

      const response = await withKey(
        http()
          .post('/deals/12/products')
          .send({
            items: [{ product_id: 40, price_kopecks: 53_400, quantity: 2 }],
          }),
      );

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        id: 3,
        added: 1,
        skipped: 0,
        amount_total: 107_800,
      });
      expect(bodyOf('/crm/v1/static/list-products')).toMatchObject({
        entity_product_list_id: 3,
        product_id: 40,
        title: 'КЕП 2 роки',
        price: 53_400,
        quantity: 2,
        amount: 106_800,
        measurement_unit_abbr: 'шт',
      });
      expect(bodyOf('/crm/v1/static/entity-product-lists/3')).toEqual({
        amount_total: 107_800,
        is_automatic_calculation: 1,
      });
    });

    it('skips a product that is already in the list, so a retry does not duplicate it', async () => {
      uspacy.replies['/crm/v1/static/entity-product-lists'] = reply({
        id: 3,
        amount_total: 106_800,
        list_products: [{ id: 1, product_id: 40 }],
      });
      uspacy.replies['/crm/v1/static/entity-product-lists/3'] = reply({
        id: 3,
      });

      const response = await withKey(
        http()
          .post('/deals/12/products')
          .send({
            items: [{ product_id: 40, price_kopecks: 53_400, quantity: 2 }],
          }),
      );

      expect(response.body).toEqual({
        id: 3,
        added: 0,
        skipped: 1,
        amount_total: 106_800,
      });
      expect(uspacy.to('/crm/v1/static/list-products')).toHaveLength(0);
    });

    it('answers 502 uspacy_contract for a product without a price or unit', async () => {
      uspacy.replies['/crm/v1/static/entity-product-lists'] = reply({
        id: 3,
        list_products: [],
      });
      uspacy.replies['/crm/v1/static/products/41'] = reply({
        id: 41,
        title: 'Послуга',
      });

      const response = await withKey(
        http()
          .post('/deals/12/products')
          .send({
            items: [{ product_id: 41, price_kopecks: 100, quantity: 1 }],
          }),
      );

      expect(response.status).toBe(502);
      expect(response.body).toEqual({ error: 'uspacy_contract' });
      expect(uspacy.to('/crm/v1/static/list-products')).toHaveLength(0);
    });

    it('answers 400 for an item without a price', async () => {
      const response = await withKey(
        http()
          .post('/deals/12/products')
          .send({ items: [{ product_id: 40 }] }),
      );

      expect(response.status).toBe(400);
      expect(uspacy.requests).toHaveLength(0);
    });

    it('reads the product list of a deal and the catalogue', async () => {
      uspacy.replies['/crm/v1/static/entity-product-lists'] = reply({
        id: 3,
        amount_total: 0,
        list_products: [],
      });
      uspacy.replies['/crm/v1/static/products'] = reply({
        data: [
          {
            id: 40,
            title: 'КЕП',
            type: 'service',
            measurement_unit: { abbr: 'шт' },
          },
        ],
      });

      const list = await withKey(http().get('/deals/12/products'));
      const catalogue = await withKey(http().get('/products'));

      expect(list.body).toEqual({ id: 3, amount_total: 0, products: [] });
      expect(catalogue.body).toEqual({
        products: [{ id: 40, title: 'КЕП', type: 'service', unit: 'шт' }],
      });
    });

    it('lists the templates of a funnel, builds a document and reads its files', async () => {
      uspacy.replies['/crm/v1/entity'] = reply({
        data: [
          { id: 1, table_name: 'leads' },
          { id: 4, table_name: 'deals' },
        ],
      });
      uspacy.replies['/crm/v1/documents/templates'] = reply({
        data: [{ id: 2, name: 'Рахунок ФОП', code: 'x' }],
      });
      uspacy.replies['/crm/v1/documents'] = reply({
        id: 9,
        name: 'Рахунок',
        number: 15,
        files: [],
      });
      uspacy.replies['/files/v1/files'] = reply({
        data: [
          {
            id: 5,
            originalFilename: 'rahunok.pdf',
            size: 100,
            downloadUrl: 'https://signed.example.test/x',
          },
        ],
      });

      const templates = await withKey(
        http().get('/documents/templates?funnel_id=2'),
      );
      const created = await withKey(
        http().post('/documents').send({ deal_id: 12, template_id: 2 }),
      );
      const files = await withKey(http().get('/documents/9/files'));

      expect(templates.body).toEqual({
        templates: [{ id: 2, name: 'Рахунок ФОП' }],
      });
      const q = new URL(
        uspacy.to('/crm/v1/documents/templates')[0]!.url!,
        'http://x',
      ).searchParams;
      expect(q.get('binding_entities[0][entity_id]')).toBe('4');
      expect(q.get('binding_entities[0][funnels][0]')).toBe('2');
      expect(created.body).toEqual({ id: 9, name: 'Рахунок', number: 15 });
      expect(bodyOf('/crm/v1/documents')).toEqual({
        entity_type: 'deals',
        entity_id: 12,
        template_id: 2,
      });
      expect(files.body).toEqual({
        files: [{ id: 5, name: 'rahunok.pdf', size: 100 }],
      });
      // signed links stay inside Uspacy
      expect(files.text).not.toContain('signed.example.test');
    });

    it('deletes a document', async () => {
      uspacy.replies['/crm/v1/documents/9'] = reply('', 204);

      const response = await withKey(http().delete('/documents/9'));

      expect(response.status).toBe(204);
    });
  });

  describe('reference data', () => {
    it('lists funnels with stages, requisites and users without e-mails', async () => {
      uspacy.replies['/crm/v1/entities/deals/funnel'] = reply([
        { id: 2, title: 'КЕП', stages: [{ id: 6, title: 'Нова', color: 'x' }] },
      ]);
      uspacy.replies['/crm/v1/requisites/'] = reply({
        data: [
          {
            id: 1,
            name: 'ФОП',
            is_basic: true,
            fields: { values: { secret: 'x' } },
          },
        ],
      });
      uspacy.replies['/company/v1/users'] = reply([
        {
          id: 7,
          firstName: 'Ім',
          lastName: 'Прізв',
          active: true,
          email: [{ value: 'a@example.test' }],
        },
      ]);

      const funnels = await withKey(http().get('/funnels/deals'));
      const requisites = await withKey(http().get('/requisites'));
      const users = await withKey(http().get('/users'));

      expect(funnels.body).toEqual({
        funnels: [{ id: 2, title: 'КЕП', stages: [{ id: 6, title: 'Нова' }] }],
      });
      expect(requisites.body).toEqual({
        requisites: [{ id: 1, name: 'ФОП', is_basic: true }],
      });
      expect(users.body).toEqual({
        users: [{ id: 7, first_name: 'Ім', last_name: 'Прізв', active: true }],
      });
      expect(users.text).not.toContain('a@example.test');
    });

    it('answers 400 for an unknown funnel kind', async () => {
      const response = await withKey(http().get('/funnels/companies'));

      expect(response.status).toBe(400);
    });
  });

  it('answers 503 uspacy_unavailable and 502 uspacy_contract like the other routes', async () => {
    uspacy.replies['/crm/v1/entities/deals/1'] = reply('', 500);
    uspacy.replies['/crm/v1/entities/deals/2'] = reply({ title: 'без id' });

    const down = await withKey(http().get('/entities/deals/1'));
    const broken = await withKey(http().get('/entities/deals/2'));

    expect(down.status).toBe(503);
    expect(down.body).toEqual({ error: 'uspacy_unavailable' });
    expect(broken.status).toBe(502);
    expect(broken.body).toEqual({ error: 'uspacy_contract' });
  });
});
