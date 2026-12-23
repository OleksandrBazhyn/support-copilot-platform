import { z } from 'zod';
import { defineEndpoint } from './endpoint.js';

// The reads behind "which company does this phone belong to". Each is a
// function: the phone or an id is part of the URL. The endpoint `name` stays
// fixed and holds no data, so errors and logs never carry them. Schemas keep
// only the fields that are used; everything else Uspacy sends is dropped.

/** The custom field "EDRPOU/IPN" of a company on the owner's portal. */
export const EDRPOU_FIELD = 'uf_crm_1632905074';

/** Companies of one contact: the first page is all that is asked for. */
export const COMPANIES_PAGE_SIZE = 20;

const READ_TIMEOUT_MS = 15_000;

const get = <R extends z.ZodType>(name: string, path: string, response: R) =>
  defineEndpoint({
    name,
    method: 'GET',
    path,
    body: z.undefined(),
    response,
    timeoutMs: READ_TIMEOUT_MS,
  });

const id = z.object({ id: z.number().int() });

const searchResponse = z.object({
  data: z.object({
    // a group may be missing when nothing of its kind is found
    contacts: z.array(id).default([]),
    leads: z.array(id).default([]),
    // a company found by the phone itself: a title, no EDRPOU
    companies: z.array(id.extend({ title: z.string().nullish() })).default([]),
  }),
});

const companiesResponse = z.object({
  data: z.array(
    z.object({
      id: z.number().int(),
      title: z.string(),
      // a custom field: text, a number, a list, an object or nothing; the
      // caller checks its form
      [EDRPOU_FIELD]: z.unknown().optional(),
    }),
  ),
});

const companyCardResponse = z.object({
  entity: z.object({ [EDRPOU_FIELD]: z.unknown().optional() }),
});

// `companies` are the cards the owner linked to the lead; Uspacy sends an empty
// string instead of an empty list
const leadResponse = z.object({
  entity: z.object({
    company_name: z.string().nullish(),
    companies: z
      .union([
        z.array(z.object({ id: z.number(), title: z.string().nullish() })),
        z.literal(''),
      ])
      .nullish(),
  }),
});

/** `phone` in the form `380XXXXXXXXX`. */
export const searchByPhoneEndpoint = (phone: string) =>
  get(
    'search_by_phone',
    `/search/v1/search?${new URLSearchParams({ q: phone })}`,
    searchResponse,
  );

export const contactCompaniesEndpoint = (contactId: number) => {
  const query = new URLSearchParams({
    page: '1',
    list: String(COMPANIES_PAGE_SIZE),
  });
  for (const field of ['id', 'title', EDRPOU_FIELD]) {
    query.append('table_fields[]', field);
  }
  query.set('sort_by[updated_at]', 'desc');
  query.set('boolean_operator', 'AND');
  return get(
    'contact_companies',
    `/crm/v1/entities/contacts/${Math.trunc(contactId)}/related/companies/?${query}`,
    companiesResponse,
  );
};

export const leadCompanyEndpoint = (leadId: number) =>
  get('lead_company', `/gateway/v1/leads/${Math.trunc(leadId)}`, leadResponse);

/** The card of one company: only its EDRPOU field is read. */
export const companyCardEndpoint = (companyId: number) =>
  get(
    'company_card',
    `/gateway/v1/companies/${Math.trunc(companyId)}`,
    companyCardResponse,
  );
