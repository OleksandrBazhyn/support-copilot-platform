import { z } from 'zod';
import { defineEndpoint } from './endpoint.js';
import { EDRPOU_FIELD } from './companies.js';

// CRM records of the four kinds the owner works with, found in the
// Uspacy web UI (HAR, 23.12.2026) and in the owner's deals script. Each
// endpoint is a function (an id or a search value is part of the URL); its
// `name` is fixed and holds no data. Bodies are free-form here: the gateway
// checks the fields it accepts before anything reaches this layer.

export const ENTITY_KINDS = [
  'companies',
  'contacts',
  'leads',
  'deals',
] as const;
export type EntityKind = (typeof ENTITY_KINDS)[number];

const READ_TIMEOUT_MS = 15_000;
const WRITE_TIMEOUT_MS = 30_000;

const int = (value: number): number => Math.trunc(value);

/** A record as Uspacy sends it: only `id` is required, the rest passes. */
const record = z.looseObject({ id: z.number().int() });
const list = z.looseObject({ data: z.array(record) });
const fields = z.record(z.string(), z.unknown());

const read = <R extends z.ZodType>(name: string, path: string, response: R) =>
  defineEndpoint({
    name,
    method: 'GET',
    path,
    body: z.undefined(),
    response,
    timeoutMs: READ_TIMEOUT_MS,
  });

export const createEntityEndpoint = (kind: EntityKind) =>
  defineEndpoint({
    name: `create_${kind}`,
    method: 'POST',
    path: `/crm/v1/entities/${kind}`,
    body: fields,
    response: record,
    timeoutMs: WRITE_TIMEOUT_MS,
  });

export const getEntityEndpoint = (kind: EntityKind, id: number) =>
  read(`get_${kind}`, `/crm/v1/entities/${kind}/${int(id)}`, record);

export const updateEntityEndpoint = (kind: EntityKind, id: number) =>
  defineEndpoint({
    name: `update_${kind}`,
    method: 'PATCH',
    path: `/crm/v1/entities/${kind}/${int(id)}`,
    body: fields,
    response: record,
    timeoutMs: WRITE_TIMEOUT_MS,
  });

export const deleteEntityEndpoint = (kind: EntityKind, id: number) =>
  defineEndpoint({
    name: `delete_${kind}`,
    method: 'DELETE',
    path: `/crm/v1/entities/${kind}/${int(id)}`,
    body: z.undefined(),
    // 204 with no body is what the UI got; any other body is not an error
    response: z.unknown().transform(() => undefined),
    timeoutMs: WRITE_TIMEOUT_MS,
  });

/** Companies whose EDRPOU field contains the code (`like`: the caller narrows). */
export const companiesByEdrpouEndpoint = (edrpou: string) => {
  const query = new URLSearchParams({ page: '1', list: '100' });
  // the most recently updated company comes first, as in the owner's script
  query.set('sort_by[updated_at]', 'desc');
  query.set('filters[filters][0][field]', EDRPOU_FIELD);
  query.set('filters[filters][0][operator]', 'like');
  query.set('filters[filters][0][values]', edrpou);
  for (const field of ['id', 'title', 'owner', 'contacts', EDRPOU_FIELD]) {
    query.append('table_fields[]', field);
  }
  return read(
    'companies_by_edrpou',
    `/crm/v1/entities/companies/?${query}`,
    list,
  );
};

/** Contacts with this phone (`380XXXXXXXXX`) or this e-mail. */
export const contactsByPhoneEndpoint = (phone: string) =>
  contactsBy('phone', phone);
export const contactsByEmailEndpoint = (email: string) =>
  contactsBy('email', email);

const contactsBy = (field: 'phone' | 'email', value: string) => {
  const query = new URLSearchParams({ boolean_operator: 'OR', list: '20' });
  query.set(`${field}[0]`, value);
  ['phone', 'email', 'title', 'owner'].forEach((name, index) =>
    query.set(`table_fields[${index}]`, name),
  );
  return read(
    `contacts_by_${field}`,
    `/crm/v1/entities/contacts?${query}`,
    list,
  );
};

const relatedQuery = () => {
  const query = new URLSearchParams({ page: '1', list: '20' });
  query.set('sort_by[updated_at]', 'desc');
  query.set('boolean_operator', 'AND');
  return query;
};

export const companyDealsEndpoint = (companyId: number) =>
  read(
    'company_deals',
    `/crm/v1/entities/companies/${int(companyId)}/related/deals/?${relatedQuery()}`,
    list,
  );

export const contactLeadsEndpoint = (contactId: number) =>
  read(
    'contact_leads',
    `/crm/v1/entities/contacts/${int(contactId)}/related/leads/?${relatedQuery()}`,
    list,
  );

// ---- reference data: funnels, users, requisites

const funnels = z.array(
  z.looseObject({
    id: z.number().int(),
    title: z.string(),
    stages: z.array(z.looseObject({ id: z.number().int(), title: z.string() })),
  }),
);
export const funnelsEndpoint = (kind: 'deals' | 'leads') =>
  read(`${kind}_funnels`, `/crm/v1/entities/${kind}/funnel`, funnels);

export const usersEndpoint = read(
  'users',
  '/company/v1/users?list=all',
  z.array(z.looseObject({ id: z.number().int() })),
);

export const requisitesEndpoint = read(
  'requisites',
  '/crm/v1/requisites/',
  z.looseObject({ data: z.array(z.looseObject({ id: z.number().int() })) }),
);

/** Tables of the CRM; the deals table id is what the template filter needs. */
export const entityTablesEndpoint = read(
  'entity_tables',
  '/crm/v1/entity?with-funnels=true',
  z.looseObject({
    data: z.array(
      z.looseObject({ id: z.number().int(), table_name: z.string() }),
    ),
  }),
);
