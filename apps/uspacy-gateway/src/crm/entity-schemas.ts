import { EDRPOU_FIELD, type EntityKind } from '@support-copilot/uspacy-client';
import { z } from 'zod';

// The fields of a record the gateway accepts: the ones the owner's UI and
// scripts set. Anything else is refused (`400`), so no unknown field is
// written to the CRM by accident. A phone is `380XXXXXXXXX`, as everywhere.

const ids = z.array(z.number().int().positive()).max(20);
const phones = z.array(z.string().regex(/^\d{12}$/)).max(5);
const emails = z.array(z.email()).max(5);
const text = (max: number) => z.string().min(1).max(max);

const person = {
  owner: z.number().int().positive(),
  source: text(100),
  phone: phones,
  email: emails,
};

const shapes = {
  companies: {
    ...person,
    title: text(255),
    company_name: text(255),
    // 8, 10 or 12 digits (D-64); written to the portal's custom field
    edrpou: z.string().regex(/^(\d{8}|\d{10}|\d{12})$/),
    contacts: ids,
  },
  contacts: {
    ...person,
    title: text(255),
    first_name: text(100),
    last_name: text(100),
    patronymic: text(100),
    companies: ids,
  },
  leads: {
    ...person,
    title: text(255),
    company_name: text(255),
    funnel_id: z.number().int().positive(),
    kanban_stage_id: z.number().int().positive(),
    contacts: ids,
    companies: ids,
  },
  deals: {
    title: text(255),
    owner: person.owner,
    source: person.source,
    funnel_id: z.number().int().positive(),
    kanban_stage_id: z.number().int().positive(),
    contacts: ids,
    companies: ids,
    // the budget is in hryvnias (D-40); goods are in kopecks
    amount_of_the_deal: z.strictObject({
      currency: z.literal('UAH'),
      value: z.number().nonnegative(),
    }),
  },
} as const;

/** A new record: `title` is required, the rest is optional. */
export const createSchema = (kind: EntityKind) =>
  z.strictObject(
    Object.fromEntries(
      Object.entries(shapes[kind]).map(([name, schema]) => [
        name,
        name === 'title' ? schema : schema.optional(),
      ]),
    ),
  );

/** An edit: at least one field; a list replaces the whole list. */
export const updateSchema = (kind: EntityKind) =>
  z
    .strictObject(
      Object.fromEntries(
        Object.entries(shapes[kind]).map(([name, schema]) => [
          name,
          schema.optional(),
        ]),
      ),
    )
    .refine((body) => Object.values(body).some((value) => value !== undefined));

/** The body as Uspacy wants it: lists of typed values, the EDRPOU field. */
export const toUspacy = (
  input: Record<string, unknown>,
): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(input)) {
    if (value === undefined) continue;
    if (name === 'edrpou') out[EDRPOU_FIELD] = value;
    else if (name === 'phone') {
      out.phone = (value as string[]).map((phone) => ({
        type: 'WORK',
        value: phone,
        sort: '',
        id: '',
      }));
    } else if (name === 'email') {
      out.email = (value as string[]).map((email) => ({
        type: 'work',
        value: email,
        main: false,
        sort: '',
        id: '',
      }));
    } else out[name] = value;
  }
  return out;
};
