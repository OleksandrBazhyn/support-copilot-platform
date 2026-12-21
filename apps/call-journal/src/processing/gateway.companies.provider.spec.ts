import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { GatewayCompaniesProvider } from './gateway.companies.provider.js';
import {
  CompaniesUnavailableError,
  ProcessingError,
} from './processing.errors.js';

// fixtures: not a real key, phone or company
const KEY = 'fixture-q7Zr3Lm9Xv2Kd8Wn5Tb1Hc4Gs6Jy0Fp';
const PHONE = '380000000001';
const COMPANIES = [
  { title: 'Тест ТОВ', edrpou: '12345678' },
  { title: 'Тест ФОП', edrpou: null },
];

interface Received {
  method?: string;
  url?: string;
  headers: IncomingMessage['headers'];
  body: string;
}

describe('GatewayCompaniesProvider (D-61, D-62)', () => {
  let server: Server;
  let url: string;
  let received: Received[];
  let answer: (response: ServerResponse) => void;

  const provider = (overrides = {}) =>
    new GatewayCompaniesProvider({ url, key: KEY, ...overrides });
  const reply =
    (status: number, body: string) =>
    (response: ServerResponse): void => {
      response.writeHead(status).end(body);
    };
  const ok = (value: unknown) => reply(200, JSON.stringify(value));
  const failureOf = async (call: Promise<unknown>) => {
    try {
      await call;
    } catch (error) {
      return error as Error;
    }
    throw new Error('expected the call to fail');
  };
  // no phone, name, code or answer text in a message
  const expectClean = (error: Error) => {
    for (const secret of [KEY, PHONE, 'Тест', '12345678', 'secret-text']) {
      expect(error.message).not.toContain(secret);
    }
  };

  beforeEach(async () => {
    received = [];
    answer = ok({ companies: COMPANIES, source: 'contact' });
    server = createServer((request, response) => {
      const item: Received = {
        method: request.method,
        url: request.url,
        headers: request.headers,
        body: '',
      };
      received.push(item);
      request.setEncoding('utf8');
      request.on('data', (chunk: string) => (item.body += chunk));
      request.on('end', () => answer(response));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  });

  it('posts the phone with the key to /companies-by-phone and returns the list', async () => {
    await expect(provider().companiesByPhone(PHONE)).resolves.toEqual(
      COMPANIES,
    );

    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      method: 'POST',
      url: '/companies-by-phone',
    });
    expect(received[0]!.headers['x-api-key']).toBe(KEY);
    expect(JSON.parse(received[0]!.body)).toEqual({ phone: PHONE });
  });

  it('keeps a path prefix of the base address', async () => {
    await provider({ url: `${url}/api/?x=1` }).companiesByPhone(PHONE);

    expect(received[0]!.url).toBe('/api/companies-by-phone');
  });

  it('returns an empty list (source none)', async () => {
    answer = ok({ companies: [], source: 'none' });

    await expect(provider().companiesByPhone(PHONE)).resolves.toEqual([]);
  });

  it('accepts a 10-digit code', async () => {
    answer = ok({
      companies: [{ title: 'Тест ФОП', edrpou: '1234567890' }],
      source: 'company',
    });

    await expect(provider().companiesByPhone(PHONE)).resolves.toHaveLength(1);
  });

  it.each([
    ['not JSON', 'secret-text'],
    ['no companies field', JSON.stringify({ source: 'none' })],
    [
      'companies not an array',
      JSON.stringify({ companies: {}, source: 'none' }),
    ],
  ])(
    'an answer with %s: ProcessingError, not "unavailable"',
    async (_c, body) => {
      answer = reply(200, body);

      const error = await failureOf(provider().companiesByPhone(PHONE));

      expect(error).toBeInstanceOf(ProcessingError);
      expect(error).not.toBeInstanceOf(CompaniesUnavailableError);
      expectClean(error);
    },
  );

  it('turns a bad code into null instead of refusing the whole answer', async () => {
    answer = ok({
      companies: [
        { title: 'Тест А', edrpou: '123' },
        { title: 'Тест Б' },
        { title: 'Тест В', edrpou: 12345678 },
        { title: 'Тест Г', edrpou: ' 12345678 ' },
        { title: 'Тест Д', edrpou: '1234567890' },
        { title: 'Тест Е', edrpou: '123456789012' },
        { title: 'Тест Є', edrpou: '1234567890123' },
      ],
      source: 'contact',
    });

    await expect(provider().companiesByPhone(PHONE)).resolves.toEqual([
      { title: 'Тест А', edrpou: null },
      { title: 'Тест Б', edrpou: null },
      { title: 'Тест В', edrpou: null },
      { title: 'Тест Г', edrpou: '12345678' },
      { title: 'Тест Д', edrpou: '1234567890' },
      { title: 'Тест Е', edrpou: '123456789012' },
      { title: 'Тест Є', edrpou: null },
    ]);
  });

  it.each([
    ['missing', { edrpou: '12345678' }],
    ['empty', { title: '', edrpou: '12345678' }],
    ['blank', { title: '   ', edrpou: null }],
    ['not a string', { title: 5, edrpou: null }],
  ])('skips a company whose title is %s, keeps the rest', async (_c, bad) => {
    answer = ok({ companies: [bad, COMPANIES[0]], source: 'contact' });

    await expect(provider().companiesByPhone(PHONE)).resolves.toEqual([
      COMPANIES[0],
    ]);
  });

  it('keeps the first 20 companies of a longer list', async () => {
    answer = ok({
      companies: Array.from({ length: 25 }, (_, i) => ({
        title: `Тест ${i + 1}`,
        edrpou: null,
      })),
      source: 'contact',
    });

    const list = await provider().companiesByPhone(PHONE);

    expect(list).toHaveLength(20);
    expect(list[19]!.title).toBe('Тест 20');
  });

  it('accepts any source', async () => {
    answer = ok({ companies: COMPANIES, source: 'something-new' });

    await expect(provider().companiesByPhone(PHONE)).resolves.toEqual(
      COMPANIES,
    );
  });

  it.each([
    ['uspacy_unavailable', 503],
    ['uspacy_unavailable', 502],
  ])('code %s (HTTP %i): the call waits, no attempt', async (code, status) => {
    answer = reply(status, JSON.stringify({ error: code }));

    const error = await failureOf(provider().companiesByPhone(PHONE));

    expect(error).toBeInstanceOf(CompaniesUnavailableError);
    expectClean(error);
  });

  it.each([502, 503, 504])(
    'HTTP %i without a code of ours: the call waits',
    async (status) => {
      answer = reply(status, 'secret-text');

      const error = await failureOf(provider().companiesByPhone(PHONE));

      expect(error).toBeInstanceOf(CompaniesUnavailableError);
      expectClean(error);
    },
  );

  it.each([
    ['uspacy_auth', 502],
    ['uspacy_contract', 502],
    ['unauthorized', 401],
  ])(
    'code %s (HTTP %i): ProcessingError, an attempt is used',
    async (code, status) => {
      answer = reply(status, JSON.stringify({ error: code }));

      const error = await failureOf(provider().companiesByPhone(PHONE));

      expect(error).toBeInstanceOf(ProcessingError);
      expect(error).not.toBeInstanceOf(CompaniesUnavailableError);
      expectClean(error);
    },
  );

  it.each([
    [400, 'bad_request'],
    [500, 'secret-text'],
    [404, 'secret-text'],
  ])('HTTP %i: ProcessingError', async (status, code) => {
    answer = reply(status, JSON.stringify({ error: code }));

    const error = await failureOf(provider().companiesByPhone(PHONE));

    expect(error).toBeInstanceOf(ProcessingError);
    expect(error).not.toBeInstanceOf(CompaniesUnavailableError);
    expectClean(error);
  });

  it('a 401 without a code: our key is rejected, an attempt is used', async () => {
    answer = reply(401, 'secret-text');

    const error = await failureOf(provider().companiesByPhone(PHONE));

    expect(error).toBeInstanceOf(ProcessingError);
    expect(error).not.toBeInstanceOf(CompaniesUnavailableError);
    expectClean(error);
  });

  it('a cut connection: unavailable', async () => {
    answer = (response) => response.destroy();

    const error = await failureOf(provider().companiesByPhone(PHONE));

    expect(error).toBeInstanceOf(CompaniesUnavailableError);
    expectClean(error);
  });

  it('an unreachable gateway: unavailable, the address is not in the message', async () => {
    const error = await failureOf(
      provider({ url: 'http://127.0.0.1:1' }).companiesByPhone(PHONE),
    );

    expect(error).toBeInstanceOf(CompaniesUnavailableError);
    expect(error.message).not.toContain('127.0.0.1');
  });

  it('gives up after the timeout: unavailable', async () => {
    answer = () => undefined;

    const error = await failureOf(
      provider({ timeoutMs: 50 }).companiesByPhone(PHONE),
    );

    expect(error).toBeInstanceOf(CompaniesUnavailableError);
    expect(error.message).toContain('50 ms');
  });

  it('refuses a bad address, a user name in it and a bad key at construction', () => {
    expect(() => provider({ url: 'ftp://x.test' })).toThrow();
    expect(() => provider({ url: 'http://u:p@x.test' })).toThrow();
    expect(() => provider({ key: 'a b' })).toThrow();
  });
});
