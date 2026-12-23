import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { UspacyClient } from './client.js';
import {
  companiesByEdrpouEndpoint,
  contactsByPhoneEndpoint,
  createEntityEndpoint,
  deleteEntityEndpoint,
  getEntityEndpoint,
  updateEntityEndpoint,
} from './crm.js';
import { createDocumentEndpoint } from './documents.js';
import {
  createNoteEndpoint,
  deleteNoteEndpoint,
  listNotesEndpoint,
  noNotes,
  noteBodyFor,
  updateNoteEndpoint,
} from './notes.js';
import { addListProductEndpoint, dealProductListEndpoint } from './products.js';
import { UspacyContractError } from './errors.js';

interface Seen {
  method: string;
  url: URL;
  body: unknown;
}

describe('CRM endpoints', () => {
  let server: Server;
  let uspacy: UspacyClient;
  let seen: Seen[];
  let reply: { status: number; body: string };

  beforeEach(async () => {
    seen = [];
    reply = { status: 200, body: '{"id":5}' };
    server = createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk: string) => (raw += chunk));
      request.on('end', () => {
        seen.push({
          method: request.method ?? '',
          url: new URL(request.url ?? '', 'http://x'),
          body: raw === '' ? undefined : JSON.parse(raw),
        });
        response.writeHead(reply.status).end(reply.body);
      });
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    uspacy = new UspacyClient({
      baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      email: 'a@example.test',
      password: 'fixture',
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

  it('creates, reads and edits a record by kind and id', async () => {
    await uspacy.call(createEntityEndpoint('companies'), { title: 'ТОВ Тест' });
    await uspacy.call(getEntityEndpoint('deals', 7), undefined);
    await uspacy.call(updateEntityEndpoint('contacts', 9), { title: 'Нове' });

    expect(seen.map((r) => `${r.method} ${r.url.pathname}`)).toEqual([
      'POST /crm/v1/entities/companies',
      'GET /crm/v1/entities/deals/7',
      'PATCH /crm/v1/entities/contacts/9',
    ]);
    expect(seen[0]!.body).toEqual({ title: 'ТОВ Тест' });
  });

  it('reads the empty 204 answer of a delete as nothing', async () => {
    reply = { status: 204, body: '' };

    await expect(
      uspacy.call(deleteEntityEndpoint('leads', 3), undefined),
    ).resolves.toBeUndefined();
    expect(seen[0]).toMatchObject({ method: 'DELETE' });
    expect(seen[0]!.url.pathname).toBe('/crm/v1/entities/leads/3');
  });

  it('still refuses an empty answer where a record is expected', async () => {
    reply = { status: 200, body: '' };

    await expect(
      uspacy.call(getEntityEndpoint('deals', 1), undefined),
    ).rejects.toBeInstanceOf(UspacyContractError);
  });

  it('finds companies by the EDRPOU field with the `like` filter', async () => {
    reply.body = '{"data":[{"id":1,"title":"A"}]}';

    const found = await uspacy.call(
      companiesByEdrpouEndpoint('12345678'),
      undefined,
    );

    expect(found.data).toHaveLength(1);
    const q = seen[0]!.url.searchParams;
    expect(seen[0]!.url.pathname).toBe('/crm/v1/entities/companies/');
    expect(q.get('filters[filters][0][field]')).toBe('uf_crm_1632905074');
    expect(q.get('filters[filters][0][operator]')).toBe('like');
    expect(q.get('sort_by[updated_at]')).toBe('desc');
    expect(q.get('filters[filters][0][values]')).toBe('12345678');
  });

  it('finds contacts by phone with an OR search', async () => {
    reply.body = '{"data":[]}';

    await uspacy.call(contactsByPhoneEndpoint('380000000001'), undefined);

    const q = seen[0]!.url.searchParams;
    expect(seen[0]!.url.pathname).toBe('/crm/v1/entities/contacts');
    expect(q.get('phone[0]')).toBe('380000000001');
    expect(q.get('boolean_operator')).toBe('OR');
  });

  it('writes a note as a comment with the record as rootParent', async () => {
    await uspacy.call(
      createNoteEndpoint,
      noteBodyFor({ kind: 'contacts', id: 4, title: 'Контакт' }, 'Текст'),
    );
    await uspacy.call(
      updateNoteEndpoint(11),
      noteBodyFor({ kind: 'deals', id: 8, title: 'Угода' }, 'Нове', {
        id: 11,
        authorId: 7,
        date: 1_700_000_000,
      }),
    );

    expect(seen[0]!.url.pathname).toBe('/comments/v1/comments/');
    expect(seen[0]!.body).toMatchObject({
      entityType: 'contact',
      entityId: 4,
      message: 'Текст',
      rootParent: {
        type: 'entity_crm',
        service: 'crm',
        table_name: 'contacts',
        data: { id: 4, title: 'Контакт' },
      },
    });
    expect(seen[1]).toMatchObject({ method: 'PATCH' });
    expect(seen[1]!.url.pathname).toBe('/comments/v1/comments/11');
    expect(seen[1]!.body).toMatchObject({
      entityType: 'deal',
      activityType: 'note',
      authorId: 7,
      id: 11,
    });
  });

  it('lists and deletes notes', async () => {
    reply.body = '{"data":[{"id":2,"message":"m"}]}';
    await uspacy.call(listNotesEndpoint('companies', 6), undefined);
    reply = { status: 204, body: '' };
    await uspacy.call(deleteNoteEndpoint(2), noNotes);

    const q = seen[0]!.url.searchParams;
    expect(q.get('entityType')).toBe('company');
    expect(q.get('entityId')).toBe('6');
    expect(seen[1]).toMatchObject({ method: 'DELETE', body: noNotes });
  });

  it('adds a product to a deal list and builds a document', async () => {
    reply.body = '{"id":3,"amount_total":0,"list_products":[]}';
    await uspacy.call(dealProductListEndpoint(12), undefined);
    reply.body = '{}';
    await uspacy.call(addListProductEndpoint, {
      entity_product_list_id: 3,
      product_id: 40,
      title: 'КЕП',
      tax_rate: 0,
      price_type_id: 1,
      price: 53_400,
      is_tax_included: 0,
      quantity: 2,
      discount_value: 0,
      discount_price: 0,
      discount_type: 'relative',
      currency: 'UAH',
      measurement_unit_abbr: 'шт',
      amount: 106_800,
    });
    reply.body = '{"id":9,"name":"Рахунок","number":4}';
    await uspacy.call(createDocumentEndpoint, {
      entity_type: 'deals',
      entity_id: 12,
      template_id: 2,
    });

    expect(seen[0]!.url.searchParams.get('entity_type')).toBe('deals');
    expect(seen[0]!.url.searchParams.get('entity_id')).toBe('12');
    expect(seen[1]!.url.pathname).toBe('/crm/v1/static/list-products');
    expect(seen[2]!.url.pathname).toBe('/crm/v1/documents');
  });
});
