import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { UspacyClient } from './client.js';
import {
  companyCardEndpoint,
  contactCompaniesEndpoint,
  EDRPOU_FIELD,
  leadCompanyEndpoint,
  searchByPhoneEndpoint,
} from './companies.js';
import { UspacyContractError } from './errors.js';

const PHONE = '380000000001';

describe('company endpoints', () => {
  let server: Server;
  let uspacy: UspacyClient;
  let urls: string[];
  let reply: { status: number; body: unknown };

  beforeEach(async () => {
    urls = [];
    reply = { status: 200, body: {} };
    server = createServer((request, response) => {
      urls.push(`${request.method} ${request.url}`);
      response.writeHead(reply.status).end(JSON.stringify(reply.body));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    uspacy = new UspacyClient({
      baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      email: 'a@example.test',
      password: 'fixture',
      // a stored token: no sign-in round trip in these tests
      tokenStore: {
        get: () =>
          Promise.resolve({
            token: 't',
            refreshToken: 'r',
            expiresAt: Date.now() + 3_600_000,
          }),
        set: () => Promise.resolve(),
      },
    });
  });
  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  });

  it('searches by phone with GET and keeps only the ids', async () => {
    reply.body = {
      data: {
        contacts: [{ id: 7, title: 'Тест', owner: 1 }],
        leads: [{ id: 9, title: 'Лід', owner: 1 }],
        companies: [{ id: 1, title: 'Тест ТОВ', owner: 2 }],
      },
    };

    const result = await uspacy.call(searchByPhoneEndpoint(PHONE), undefined);

    expect(result).toEqual({
      data: {
        contacts: [{ id: 7 }],
        leads: [{ id: 9 }],
        companies: [{ id: 1, title: 'Тест ТОВ' }],
      },
    });
    expect(urls).toEqual([`GET /search/v1/search?q=${PHONE}`]);
  });

  it('tolerates missing groups and a search company without a title', async () => {
    reply.body = { data: { companies: [{ id: 1, title: null }] } };

    const result = await uspacy.call(searchByPhoneEndpoint(PHONE), undefined);

    expect(result.data.contacts).toEqual([]);
    expect(result.data.leads).toEqual([]);
    expect(result.data.companies).toEqual([{ id: 1, title: null }]);
  });

  it('passes the EDRPOU field of any shape through', async () => {
    reply.body = {
      data: [
        { id: 1, title: 'А', [EDRPOU_FIELD]: 12345678 },
        { id: 2, title: 'Б', [EDRPOU_FIELD]: ['1'] },
        { id: 3, title: 'В', [EDRPOU_FIELD]: null },
      ],
    };

    const result = await uspacy.call(contactCompaniesEndpoint(7), undefined);

    expect(result.data.map((c) => c[EDRPOU_FIELD])).toEqual([
      12345678,
      ['1'],
      null,
    ]);
  });

  it('asks for the first page of a contact companies, newest first', async () => {
    reply.body = {
      data: [
        {
          id: 1,
          title: 'Тест ТОВ',
          [EDRPOU_FIELD]: '12345678',
          owner: 3,
          contacts: [{ id: 7 }],
        },
        { id: 2, title: 'Без коду' },
      ],
      meta: { total: 2 },
    };

    const result = await uspacy.call(contactCompaniesEndpoint(7), undefined);

    expect(result.data).toEqual([
      { id: 1, title: 'Тест ТОВ', [EDRPOU_FIELD]: '12345678' },
      { id: 2, title: 'Без коду' },
    ]);
    const url = new URL(`http://x${urls[0]!.replace('GET ', '')}`);
    expect(url.pathname).toBe('/crm/v1/entities/contacts/7/related/companies/');
    expect(url.searchParams.get('list')).toBe('20');
    expect(url.searchParams.get('page')).toBe('1');
    expect(url.searchParams.getAll('table_fields[]')).toEqual([
      'id',
      'title',
      EDRPOU_FIELD,
    ]);
    expect(url.searchParams.get('sort_by[updated_at]')).toBe('desc');
  });

  it('reads only the title and the linked companies of a lead, id and title of each', async () => {
    reply.body = {
      entity: {
        id: 9,
        title: 'Лід',
        company_name: '',
        companies: [{ id: 41, title: 'Тест ТОВ', owner: 4, phone: '' }],
      },
      timeline: {},
    };

    const result = await uspacy.call(leadCompanyEndpoint(9), undefined);

    expect(result).toEqual({
      entity: { company_name: '', companies: [{ id: 41, title: 'Тест ТОВ' }] },
    });
  });

  it('reads only company_name of a lead', async () => {
    reply.body = {
      entity: { id: 9, title: 'Лід', company_name: 'Тест ТОВ', companies: '' },
      timeline: {},
    };

    const result = await uspacy.call(leadCompanyEndpoint(9), undefined);

    expect(result).toEqual({
      entity: { company_name: 'Тест ТОВ', companies: '' },
    });
    expect(urls).toEqual(['GET /gateway/v1/leads/9']);
  });

  it('reads only the EDRPOU field of a company card, of any shape', async () => {
    reply.body = {
      entity: {
        id: 5,
        title: 'Тест ТОВ',
        [EDRPOU_FIELD]: '<span>12345678</span>',
        contacts: [{ id: 7 }],
      },
      timeline: {},
    };

    const result = await uspacy.call(companyCardEndpoint(5), undefined);

    expect(result).toEqual({
      entity: { [EDRPOU_FIELD]: '<span>12345678</span>' },
    });
    expect(urls).toEqual(['GET /gateway/v1/companies/5']);

    reply.body = { entity: { [EDRPOU_FIELD]: 12345678 } };
    expect(
      (await uspacy.call(companyCardEndpoint(5), undefined)).entity[
        EDRPOU_FIELD
      ],
    ).toBe(12345678);
  });

  it('accepts a company card without the EDRPOU field', async () => {
    reply.body = { entity: { id: 5, title: 'Тест ТОВ' } };

    const result = await uspacy.call(companyCardEndpoint(5), undefined);

    expect(result.entity[EDRPOU_FIELD]).toBeUndefined();
  });

  it('reports a contract error without the URL, which holds the phone', async () => {
    reply.body = { data: { contacts: 'nope' } };

    const error = await uspacy
      .call(searchByPhoneEndpoint(PHONE), undefined)
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(UspacyContractError);
    expect((error as Error).message).not.toContain(PHONE);
  });
});
