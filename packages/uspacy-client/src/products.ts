import { z } from 'zod';
import { defineEndpoint } from './endpoint.js';

// The goods and services of a deal. Prices are in kopecks (the deal's own
// budget is in hryvnias): D-40. The write path (`list-products`, then the
// list total) is the one the owner's deals script uses; the web UI HAR only
// reads these.

const READ_TIMEOUT_MS = 15_000;
const WRITE_TIMEOUT_MS = 30_000;

const productPrice = z.looseObject({
  price: z.number().nullish(),
  currency: z.string().nullish(),
  price_type_id: z.number().int().nullish(),
  is_tax_included: z.union([z.number(), z.boolean()]).nullish(),
  tax_rate: z.number().nullish(),
});

const product = z.looseObject({
  id: z.number().int(),
  title: z.string(),
  type: z.string().nullish(),
  measurement_unit: z.looseObject({ abbr: z.string() }).nullish(),
  prices: z.array(productPrice).nullish(),
});

const get = <R extends z.ZodType>(name: string, path: string, response: R) =>
  defineEndpoint({
    name,
    method: 'GET',
    path,
    body: z.undefined(),
    response,
    timeoutMs: READ_TIMEOUT_MS,
  });

export const productsEndpoint = get(
  'products',
  `/crm/v1/static/products?${new URLSearchParams({ 'is_active[]': '1', list: '100' })}`,
  z.looseObject({ data: z.array(product) }),
);

export const productEndpoint = (productId: number) =>
  get('product', `/crm/v1/static/products/${Math.trunc(productId)}`, product);

const entityProductList = z.looseObject({
  id: z.number().int(),
  amount_total: z.number().nullish(),
  list_products: z.array(z.looseObject({ id: z.number().int() })).nullish(),
});

export const dealProductListEndpoint = (dealId: number) =>
  get(
    'deal_product_list',
    `/crm/v1/static/entity-product-lists?${new URLSearchParams({
      entity_type: 'deals',
      entity_id: String(Math.trunc(dealId)),
    })}`,
    entityProductList,
  );

const listProduct = z.object({
  entity_product_list_id: z.number().int(),
  product_id: z.number().int(),
  title: z.string(),
  tax_rate: z.number(),
  price_type_id: z.number().int(),
  price: z.number().int(),
  is_tax_included: z.union([z.number(), z.boolean()]),
  quantity: z.number().int().positive(),
  discount_value: z.number(),
  discount_price: z.number(),
  discount_type: z.literal('relative'),
  currency: z.string(),
  measurement_unit_abbr: z.string(),
  amount: z.number().int(),
});
export type ListProduct = z.input<typeof listProduct>;

export const addListProductEndpoint = defineEndpoint({
  name: 'add_list_product',
  method: 'POST',
  path: '/crm/v1/static/list-products',
  body: listProduct,
  response: z.looseObject({}),
  timeoutMs: WRITE_TIMEOUT_MS,
});

export const updateProductListEndpoint = (listId: number) =>
  defineEndpoint({
    name: 'update_product_list',
    method: 'PATCH',
    path: `/crm/v1/static/entity-product-lists/${Math.trunc(listId)}`,
    body: z.object({
      amount_total: z.number().int(),
      is_automatic_calculation: z.literal(1),
    }),
    response: z.looseObject({}),
    timeoutMs: WRITE_TIMEOUT_MS,
  });
