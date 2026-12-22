import { z } from 'zod';
import { defineEndpoint } from './endpoint.js';

// Deals are only counted: Uspacy answers a list with `meta.total`, so one row
// per page is enough and no deal (a title, a client) is read at all.

const READ_TIMEOUT_MS = 15_000;

const countResponse = z.object({
  meta: z.object({ total: z.number().int().nonnegative() }),
});

/**
 * Deals of one owner (the responsible) created between two moments, Unix
 * seconds, both included. The filter is the one the Uspacy list screen sends.
 */
export const createdDealsCountEndpoint = (
  ownerId: number,
  fromSeconds: number,
  toSeconds: number,
) => {
  const query = new URLSearchParams({ page: '1', list: '1' });
  query.set('table_fields[]', 'id');
  query.set('filters[condition]', 'and');
  query.set('filters[filters][0][field]', 'owner');
  query.set('filters[filters][0][operator]', 'eq');
  query.set('filters[filters][0][values][0]', String(Math.trunc(ownerId)));
  query.set('filters[filters][1][field]', 'created_at');
  query.set('filters[filters][1][operator]', 'gte-lte');
  query.set(
    'filters[filters][1][values][0][from]',
    String(Math.trunc(fromSeconds)),
  );
  query.set(
    'filters[filters][1][values][0][to]',
    String(Math.trunc(toSeconds)),
  );
  return defineEndpoint({
    name: 'created_deals_count',
    method: 'GET',
    path: `/crm/v1/entities/deals/?${query}`,
    body: z.undefined(),
    response: countResponse,
    timeoutMs: READ_TIMEOUT_MS,
  });
};
