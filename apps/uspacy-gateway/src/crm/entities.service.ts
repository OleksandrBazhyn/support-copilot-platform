import { Injectable } from '@nestjs/common';
import {
  companiesByEdrpouEndpoint,
  companyDealsEndpoint,
  contactLeadsEndpoint,
  contactsByEmailEndpoint,
  contactsByPhoneEndpoint,
  createEntityEndpoint,
  deleteEntityEndpoint,
  EDRPOU_FIELD,
  getEntityEndpoint,
  updateEntityEndpoint,
  UspacyClient,
  type EntityKind,
} from '@support-copilot/uspacy-client';
import { edrpouOf } from '../companies/edrpou.js';
import { toUspacy } from './entity-schemas.js';

type Row = Record<string, unknown>;

@Injectable()
export class EntitiesService {
  constructor(private readonly uspacy: UspacyClient) {}

  create(kind: EntityKind, body: Row): Promise<Row> {
    return this.uspacy.call(createEntityEndpoint(kind), toUspacy(body));
  }

  get(kind: EntityKind, id: number): Promise<Row> {
    return this.uspacy.call(getEntityEndpoint(kind, id), undefined);
  }

  update(kind: EntityKind, id: number, body: Row): Promise<Row> {
    return this.uspacy.call(updateEntityEndpoint(kind, id), toUspacy(body));
  }

  async remove(kind: EntityKind, id: number): Promise<void> {
    await this.uspacy.call(deleteEntityEndpoint(kind, id), undefined);
  }

  async dealsOfCompany(id: number): Promise<{ data: Row[] }> {
    return this.uspacy.call(companyDealsEndpoint(id), undefined);
  }

  async leadsOfContact(id: number): Promise<{ data: Row[] }> {
    return this.uspacy.call(contactLeadsEndpoint(id), undefined);
  }

  /**
   * Companies with exactly this code. Uspacy's filter is a substring match,
   * so the field is cleaned the way D-64 does and compared whole.
   */
  async companiesByEdrpou(edrpou: string): Promise<{ companies: Row[] }> {
    const { data } = await this.uspacy.call(
      companiesByEdrpouEndpoint(edrpou),
      undefined,
    );
    return {
      companies: data
        .filter((company) => edrpouOf(company[EDRPOU_FIELD]) === edrpou)
        .map((company) => ({
          id: company.id,
          title: company.title,
          edrpou,
          owner: company.owner,
        })),
    };
  }

  async contactsBy(
    by: { phone: string } | { email: string },
  ): Promise<{ contacts: Row[] }> {
    const endpoint =
      'phone' in by
        ? contactsByPhoneEndpoint(by.phone)
        : contactsByEmailEndpoint(by.email);
    const { data } = await this.uspacy.call(endpoint, undefined);
    return {
      contacts: data.map((contact) => ({
        id: contact.id,
        title: contact.title,
        owner: contact.owner,
      })),
    };
  }
}
