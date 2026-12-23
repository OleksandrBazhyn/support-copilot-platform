import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { UspacyClient } from '@support-copilot/uspacy-client';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { FIXTURE_KEYS } from './support/fixture-keys.js';
import {
  companyCardPath,
  contactCompaniesPath,
  FakeUspacy,
  FIXTURE_JWT,
  leadPath,
  SEARCH,
  SIGN_IN,
} from './support/fake-uspacy.js';

const KEY = FIXTURE_KEYS.n8n;
const PASSWORD = 'fixture-uspacy-password';
const PHONE = '380000000001';
const EDRPOU_FIELD = 'uf_crm_1632905074';
const SECRETS = [
  PHONE,
  'Тест ТОВ',
  'Інша ТОВ',
  'Лід ТОВ',
  'Пошук ТОВ',
  'Картка ТОВ',
  '12345678',
  KEY,
  PASSWORD,
  FIXTURE_JWT,
];

const company = (id: number, title: string, edrpou?: unknown) => ({
  id,
  title,
  owner: 5,
  [EDRPOU_FIELD]: edrpou,
  contacts: [{ id: 1 }],
});

describe('POST /companies-by-phone (e2e, fake Uspacy)', () => {
  let app: NestExpressApplication;
  let uspacy: FakeUspacy;
  let logged: string[];

  const search = (
    contacts: number[],
    leads: number[] = [],
    found: { id: number; title: string | null }[] = [],
  ) => {
    uspacy.replies[SEARCH] = {
      status: 200,
      body: JSON.stringify({
        data: {
          contacts: contacts.map((id) => ({ id, title: 'x', owner: 1 })),
          leads: leads.map((id) => ({ id, title: 'x', owner: 1 })),
          companies: found.map((c) => ({ ...c, owner: 1 })),
        },
      }),
    };
  };
  const companies = (contactId: number, list: unknown[]) => {
    uspacy.replies[contactCompaniesPath(contactId)] = {
      status: 200,
      body: JSON.stringify({ data: list, meta: { total: list.length } }),
    };
  };
  const card = (id: number, edrpou?: unknown) => {
    uspacy.replies[companyCardPath(id)] = {
      status: 200,
      body: JSON.stringify({
        entity: { id, title: 'Картка ТОВ', [EDRPOU_FIELD]: edrpou },
      }),
    };
  };
  const lead = (id: number, companyName: string) => {
    uspacy.replies[leadPath(id)] = {
      status: 200,
      body: JSON.stringify({ entity: { id, company_name: companyName } }),
    };
  };
  // the card of a lead: the companies linked to it (what the owner does during the call)
  // and company_name, which may be empty
  const leadLinked = (id: number, linked: unknown, companyName = '') => {
    uspacy.replies[leadPath(id)] = {
      status: 200,
      body: JSON.stringify({
        entity: { id, company_name: companyName, companies: linked },
      }),
    };
  };
  const ask = (body: unknown = { phone: PHONE }) =>
    request(app.getHttpServer())
      .post('/companies-by-phone')
      .set('x-api-key', KEY)
      .send(body as object);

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

  const expectOnlyError = (response: request.Response, error: string) => {
    expect(response.body).toEqual({ error });
    for (const secret of SECRETS) expect(response.text).not.toContain(secret);
  };

  it('returns the companies of a contact in Uspacy order, title and EDRPOU only', async () => {
    search([1]);
    companies(1, [
      company(10, 'Тест ТОВ', '12345678'),
      company(11, 'Інша ТОВ', '1234567890'),
    ]);

    const response = await ask();

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      companies: [
        { title: 'Тест ТОВ', edrpou: '12345678' },
        { title: 'Інша ТОВ', edrpou: '1234567890' },
      ],
      source: 'contact',
    });
    expect(response.text).not.toMatch(/owner|contacts|"id"/);
    expect(uspacy.to(SEARCH)[0]!.url).toBe(`${SEARCH}?q=${PHONE}`);
    expect(uspacy.to(SEARCH)[0]!.authorization).toBe(`Bearer ${FIXTURE_JWT}`);
  });

  it('merges the companies of several contacts without duplicates', async () => {
    search([1, 2]);
    companies(1, [company(10, 'Тест ТОВ', '12345678')]);
    companies(2, [
      company(10, 'Тест ТОВ', '12345678'),
      company(12, 'Інша ТОВ', '87654321'),
    ]);

    const response = await ask();

    expect(response.body).toEqual({
      companies: [
        { title: 'Тест ТОВ', edrpou: '12345678' },
        { title: 'Інша ТОВ', edrpou: '87654321' },
      ],
      source: 'contact',
    });
  });

  it('asks about three contacts at most', async () => {
    search([1, 2, 3, 4]);
    for (const id of [1, 2, 3, 4]) companies(id, []);

    await ask();

    expect(uspacy.to(contactCompaniesPath(3))).toHaveLength(1);
    expect(uspacy.to(contactCompaniesPath(4))).toHaveLength(0);
  });

  it('goes on to the company named on a lead when a contact has no companies', async () => {
    search([1], [9]);
    companies(1, []);
    lead(9, 'Лід ТОВ');

    const response = await ask();

    expect(response.body).toEqual({
      companies: [{ title: 'Лід ТОВ', edrpou: null }],
      source: 'lead',
    });
  });

  it('goes on to the companies of the search when a contact has no companies', async () => {
    search([1], [9], [{ id: 20, title: 'Пошук ТОВ' }]);
    companies(1, []);
    card(20);

    const response = await ask();

    expect(response.body).toEqual({
      companies: [{ title: 'Пошук ТОВ', edrpou: null }],
      source: 'company',
    });
    expect(uspacy.to(leadPath(9))).toHaveLength(0);
  });

  it('answers none when a contact has no companies and there is no lead', async () => {
    search([1]);
    companies(1, []);

    expect((await ask()).body).toEqual({ companies: [], source: 'none' });
  });

  it('cleans a dirty EDRPOU field down to the code', async () => {
    search([1]);
    companies(1, [
      company(10, 'Тест ТОВ', 'ЄДРПОУ 12 34 56 78 (основний)'),
      company(11, 'Інша ТОВ', 123456789012),
    ]);

    const response = await ask();

    expect(response.body.companies).toEqual([
      { title: 'Тест ТОВ', edrpou: '12345678' },
      { title: 'Інша ТОВ', edrpou: '123456789012' },
    ]);
    expect(response.text).not.toContain('основний');
  });

  // the rich text editor of Uspacy saves the field as HTML: this is the shape
  // of a real company card (the code is a fixture)
  it('reads the code out of an HTML fragment in the EDRPOU field', async () => {
    search([1]);
    companies(1, [
      company(
        10,
        'Тест ТОВ',
        '<span class="text__a" style="font-size: 14px;"><span style="font-size: 14px;">12345678</span></span>',
      ),
      company(11, 'Інша ТОВ', '<p>&nbsp;<b>1234567890</b>&nbsp;</p>'),
      company(12, 'Без коду ТОВ', '<p><br></p>'),
    ]);

    const response = await ask();

    expect(response.body.companies).toEqual([
      { title: 'Тест ТОВ', edrpou: '12345678' },
      { title: 'Інша ТОВ', edrpou: '1234567890' },
      { title: 'Без коду ТОВ', edrpou: null },
    ]);
    // no markup in the answer
    expect(response.text).not.toContain('<');
  });

  it('reads a number in the EDRPOU field as digits', async () => {
    search([1]);
    companies(1, [company(10, 'Тест ТОВ', 12345678)]);

    expect((await ask()).body.companies).toEqual([
      { title: 'Тест ТОВ', edrpou: '12345678' },
    ]);
  });

  it.each([
    ['an array', ['12345678']],
    ['an object', { value: '12345678' }],
    ['a boolean', true],
  ])(
    'gives edrpou null for %s and keeps the other companies',
    async (_, value) => {
      search([1]);
      companies(1, [
        company(10, 'Тест ТОВ', value),
        company(11, 'Інша ТОВ', '87654321'),
      ]);

      const response = await ask();

      expect(response.status).toBe(200);
      expect(response.body.companies).toEqual([
        { title: 'Тест ТОВ', edrpou: null },
        { title: 'Інша ТОВ', edrpou: '87654321' },
      ]);
    },
  );

  it('answers with the lead when the search has no contacts and companies groups', async () => {
    uspacy.replies[SEARCH] = {
      status: 200,
      body: JSON.stringify({ data: { leads: [{ id: 9 }] } }),
    };
    lead(9, 'Лід ТОВ');

    const response = await ask();

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      companies: [{ title: 'Лід ТОВ', edrpou: null }],
      source: 'lead',
    });
  });

  it('skips a company of the search without a title', async () => {
    search(
      [],
      [],
      [
        { id: 20, title: null },
        { id: 21, title: 'Інша ТОВ' },
      ],
    );
    card(21);

    const response = await ask();

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      companies: [{ title: 'Інша ТОВ', edrpou: null }],
      source: 'company',
    });
  });

  it('prefers the companies of a contact to those the search found', async () => {
    search([1], [], [{ id: 20, title: 'Пошук ТОВ' }]);
    companies(1, [company(10, 'Тест ТОВ', '12345678')]);
    card(20, '87654321');

    const response = await ask();

    expect(response.body).toEqual({
      companies: [{ title: 'Тест ТОВ', edrpou: '12345678' }],
      source: 'contact',
    });
  });

  it('reads the EDRPOU of a company the search found from its card', async () => {
    search(
      [],
      [9],
      [
        { id: 20, title: 'Пошук ТОВ' },
        { id: 20, title: 'Пошук ТОВ' },
        { id: 21, title: 'Інша ТОВ' },
        { id: 22, title: 'Лід ТОВ' },
      ],
    );
    card(20, '12345678');
    card(21, '<span style="x">12345678</span>');
    card(22);

    const response = await ask();

    expect(response.body).toEqual({
      companies: [
        { title: 'Пошук ТОВ', edrpou: '12345678' },
        { title: 'Інша ТОВ', edrpou: '12345678' },
        { title: 'Лід ТОВ', edrpou: null },
      ],
      source: 'company',
    });
    expect(uspacy.to(companyCardPath(20))).toHaveLength(1);
    expect(uspacy.to(leadPath(9))).toHaveLength(0);
  });

  it('asks for the cards of five companies at most', async () => {
    search(
      [],
      [],
      [1, 2, 3, 4, 5, 6, 7].map((id) => ({ id, title: 'Пошук ТОВ' })),
    );
    for (let id = 1; id <= 7; id++) card(id, '12345678');

    const response = await ask();

    expect(response.body.companies).toHaveLength(5);
    expect(
      uspacy.requests.filter((r) => r.url?.includes('/companies/')),
    ).toHaveLength(5);
  });

  it.each([
    ['text', 'довільний текст про компанію'],
    ['7 digits', '1234567'],
    ['empty', ''],
    ['9 digits', '123456789'],
  ])('gives edrpou null for %s', async (_, value) => {
    search([1]);
    companies(1, [company(10, 'Тест ТОВ', value)]);

    const response = await ask();

    expect(response.body.companies).toEqual([
      { title: 'Тест ТОВ', edrpou: null },
    ]);
    if (value) expect(response.text).not.toContain(value);
  });

  it('gives edrpou null when the field is missing', async () => {
    search([1]);
    companies(1, [company(10, 'Тест ТОВ')]);

    expect((await ask()).body.companies).toEqual([
      { title: 'Тест ТОВ', edrpou: null },
    ]);
  });

  it('takes company_name of the first lead when there is no contact or company', async () => {
    search([], [9, 10]);
    lead(9, ' Лід ТОВ ');

    const response = await ask();

    expect(response.body).toEqual({
      companies: [{ title: 'Лід ТОВ', edrpou: null }],
      source: 'lead',
    });
    expect(uspacy.to(leadPath(10))).toHaveLength(0);
  });

  it('takes the EDRPOU from the card of a company linked to the lead', async () => {
    search([], [9]);
    leadLinked(9, [{ id: 41, title: 'Пошук ТОВ' }]);
    card(41, '12345678');

    const response = await ask();

    expect(response.body).toEqual({
      companies: [{ title: 'Пошук ТОВ', edrpou: '12345678' }],
      source: 'lead',
    });
  });

  it('prefers the linked companies to company_name of the lead', async () => {
    search([], [9]);
    leadLinked(9, [{ id: 41, title: 'Пошук ТОВ' }], 'Лід ТОВ');
    card(41, '12345678');

    expect((await ask()).body).toEqual({
      companies: [{ title: 'Пошук ТОВ', edrpou: '12345678' }],
      source: 'lead',
    });
  });

  it.each([[''], [[]], [null]])(
    'falls back to company_name when the lead has no linked companies (%j)',
    async (linked) => {
      search([], [9]);
      leadLinked(9, linked, 'Лід ТОВ');

      expect((await ask()).body).toEqual({
        companies: [{ title: 'Лід ТОВ', edrpou: null }],
        source: 'lead',
      });
    },
  );

  it('answers none when the lead has neither linked companies nor a name', async () => {
    search([], [9]);
    leadLinked(9, '');

    expect((await ask()).body).toEqual({ companies: [], source: 'none' });
  });

  it('answers none when the lead names no company', async () => {
    search([], [9]);
    lead(9, '');

    expect((await ask()).body).toEqual({ companies: [], source: 'none' });
  });

  it('answers none when nothing is found', async () => {
    search([]);

    expect((await ask()).body).toEqual({ companies: [], source: 'none' });
  });

  it('answers 401 without a key and does not call Uspacy', async () => {
    const response = await request(app.getHttpServer())
      .post('/companies-by-phone')
      .send({ phone: PHONE });

    expect(response.status).toBe(401);
    expectOnlyError(response, 'unauthorized');
    expect(uspacy.requests).toHaveLength(0);
  });

  it.each([
    ['short', { phone: '38000000001' }],
    ['with a plus', { phone: '+380000000001' }],
    ['letters', { phone: '38000000000a' }],
    ['a number', { phone: 380000000001 }],
    ['missing', {}],
  ])(
    'answers 400 for a phone that is %s, without calling Uspacy',
    async (_, body) => {
      const response = await ask(body);

      expect(response.status).toBe(400);
      expectOnlyError(response, 'bad_request');
      expect(uspacy.requests).toHaveLength(0);
    },
  );

  describe('when Uspacy fails', () => {
    it.each([500, 429])('answers 503 on %i of the search', async (status) => {
      uspacy.replies[SEARCH] = { status, body: '' };

      const response = await ask();

      expect(response.status).toBe(503);
      expectOnlyError(response, 'uspacy_unavailable');
    });

    it('answers 503 when the companies of a contact fail', async () => {
      search([1]);
      uspacy.replies[contactCompaniesPath(1)] = { status: 500, body: '' };

      const response = await ask();

      expect(response.status).toBe(503);
      expectOnlyError(response, 'uspacy_unavailable');
    });

    it('answers 503 when the card of a company the search found fails', async () => {
      search([], [], [{ id: 20, title: 'Тест ТОВ' }]);
      uspacy.replies[companyCardPath(20)] = { status: 503, body: 'Тест ТОВ' };

      const response = await ask();

      expect(response.status).toBe(503);
      expectOnlyError(response, 'uspacy_unavailable');
    });

    it('answers 503 when Uspacy cannot be reached', async () => {
      await uspacy.stop();

      const response = await ask();

      expect(response.status).toBe(503);
      expectOnlyError(response, 'uspacy_unavailable');
    });

    it('answers 502 uspacy_contract for an answer of another shape', async () => {
      uspacy.replies[SEARCH] = { status: 200, body: '{"data":{"contacts":1}}' };

      const response = await ask();

      expect(response.status).toBe(502);
      expectOnlyError(response, 'uspacy_contract');
    });

    it('answers 502 uspacy_auth when the login of the gateway is rejected', async () => {
      uspacy.replies[SIGN_IN] = { status: 401, body: '' };

      const response = await ask();

      expect(response.status).toBe(502);
      expectOnlyError(response, 'uspacy_auth');
    });

    it('answers 502 uspacy_auth when Uspacy rejects the token of the search', async () => {
      uspacy.replies[SEARCH] = { status: 403, body: 'Тест ТОВ' };

      const response = await ask();

      expect(response.status).toBe(502);
      expectOnlyError(response, 'uspacy_auth');
    });
  });

  it('logs who asked and what happened, never the phone', async () => {
    uspacy.replies[SEARCH] = { status: 503, body: '' };

    await ask();

    expect(logged).toContainEqual(
      expect.stringContaining(
        'n8n: POST /companies-by-phone -> uspacy_unavailable',
      ),
    );
  });
});
