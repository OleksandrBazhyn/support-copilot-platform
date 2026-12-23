import { Injectable } from '@nestjs/common';
import {
  addListProductEndpoint,
  dealProductListEndpoint,
  productEndpoint,
  productsEndpoint,
  updateProductListEndpoint,
  UspacyClient,
  UspacyContractError,
} from '@support-copilot/uspacy-client';

export interface ProductItem {
  product_id: number;
  /** One unit, in kopecks. There is no default: units of the catalogue price are not confirmed. */
  price_kopecks: number;
  quantity: number;
}

@Injectable()
export class DealProductsService {
  constructor(private readonly uspacy: UspacyClient) {}

  async catalogue() {
    const { data } = await this.uspacy.call(productsEndpoint, undefined);
    return {
      products: data.map((product) => ({
        id: product.id,
        title: product.title,
        type: product.type ?? null,
        unit: product.measurement_unit?.abbr ?? null,
      })),
    };
  }

  async list(dealId: number) {
    const list = await this.uspacy.call(
      dealProductListEndpoint(dealId),
      undefined,
    );
    return {
      id: list.id,
      amount_total: list.amount_total ?? 0,
      products: list.list_products ?? [],
    };
  }

  /**
   * Adds the items one by one, as the owner's script does, then sets the
   * list total. Uspacy has no batch call: if one item fails, the earlier
   * ones stay in the list and the total is not updated, so the caller reads
   * the list and repeats only what is missing.
   */
  async add(dealId: number, items: ProductItem[]) {
    const list = await this.uspacy.call(
      dealProductListEndpoint(dealId),
      undefined,
    );
    // a retry after a failure must not add a product twice
    const present = new Set(
      (list.list_products ?? []).map((row) => row['product_id']),
    );
    let added = 0;
    let count = 0;
    for (const item of items) {
      if (present.has(item.product_id)) continue;
      const product = await this.uspacy.call(
        productEndpoint(item.product_id),
        undefined,
      );
      const catalogue = product.prices?.[0];
      // no price type or unit to copy: guessing them would write a wrong line
      if (!catalogue || !product.measurement_unit) {
        throw new UspacyContractError('product', 'no price or unit');
      }
      await this.uspacy.call(addListProductEndpoint, {
        entity_product_list_id: list.id,
        product_id: product.id,
        title: product.title,
        tax_rate: catalogue.tax_rate ?? 0,
        price_type_id: catalogue.price_type_id ?? 1,
        price: item.price_kopecks,
        is_tax_included: catalogue.is_tax_included ?? 0,
        quantity: item.quantity,
        discount_value: 0,
        discount_price: 0,
        discount_type: 'relative',
        currency: catalogue.currency ?? 'UAH',
        measurement_unit_abbr: product.measurement_unit.abbr,
        amount: item.price_kopecks * item.quantity,
      });
      added += item.price_kopecks * item.quantity;
      count += 1;
    }
    const amountTotal = (list.amount_total ?? 0) + added;
    await this.uspacy.call(updateProductListEndpoint(list.id), {
      amount_total: amountTotal,
      is_automatic_calculation: 1,
    });
    return {
      id: list.id,
      added: count,
      skipped: items.length - count,
      amount_total: amountTotal,
    };
  }
}
