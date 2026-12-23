import { BadRequestException, Injectable } from '@nestjs/common';
import {
  companyCardEndpoint,
  contactCompaniesEndpoint,
  EDRPOU_FIELD,
  leadCompanyEndpoint,
  searchByPhoneEndpoint,
  UspacyClient,
} from '@support-copilot/uspacy-client';
import { edrpouOf } from './edrpou.js';

/** Contacts asked for companies; more would only multiply requests (D-61). */
export const MAX_CONTACTS = 3;
/** Companies of the search whose card is read (D-65). */
export const MAX_SEARCH_COMPANIES = 5;
/** Leads that are looked at; the first one only. */
export const MAX_LEADS = 1;

export interface CompanyByPhone {
  title: string;
  /** 8 or 10 digits, else `null`. */
  edrpou: string | null;
}

export interface CompaniesByPhone {
  companies: CompanyByPhone[];
  source: 'contact' | 'company' | 'lead' | 'none';
}

// the normalized phone of call-journal
const PHONE = /^\d{12}$/;

@Injectable()
export class CompaniesService {
  constructor(private readonly uspacy: UspacyClient) {}

  /**
   * Companies of the contacts found by phone; when they have none, the
   * companies the search itself found; then the companies linked to the first
   * lead, else the company named on it. Nothing but title and EDRPOU leaves the gateway. The phone and the
   * titles are personal data: they are never put into an error or a log.
   */
  async byPhone(phone: unknown): Promise<CompaniesByPhone> {
    if (typeof phone !== 'string' || !PHONE.test(phone)) {
      throw new BadRequestException();
    }
    const { data } = await this.uspacy.call(
      searchByPhoneEndpoint(phone),
      undefined,
    );

    const contacts = data.contacts.slice(0, MAX_CONTACTS);
    if (contacts.length > 0) {
      // one failed contact fails the request: a choice among an incomplete
      // list of companies would be a guess
      const lists = await Promise.all(
        contacts.map((contact) =>
          this.uspacy.call(contactCompaniesEndpoint(contact.id), undefined),
        ),
      );
      const seen = new Set<number>();
      const companies: CompanyByPhone[] = [];
      for (const { data: list } of lists) {
        for (const company of list) {
          if (seen.has(company.id)) continue;
          seen.add(company.id);
          companies.push({
            title: company.title,
            edrpou: edrpouOf(company[EDRPOU_FIELD]),
          });
        }
      }
      if (companies.length > 0) return { companies, source: 'contact' };
    }

    // a company found by the phone itself: the search gives its title only,
    // so the EDRPOU comes from its card (D-65); one without a title is of no
    // use. A failed card fails the request, as a failed contact does.
    const seenIds = new Set<number>();
    const named: { id: number; title: string }[] = [];
    for (const company of data.companies) {
      const title = company.title?.trim();
      if (!title || seenIds.has(company.id)) continue;
      seenIds.add(company.id);
      named.push({ id: company.id, title });
    }
    if (named.length > 0) {
      const cards = await Promise.all(
        named
          .slice(0, MAX_SEARCH_COMPANIES)
          .map((company) =>
            this.uspacy.call(companyCardEndpoint(company.id), undefined),
          ),
      );
      return {
        companies: cards.map(({ entity }, index) => ({
          title: named[index]!.title,
          edrpou: edrpouOf(entity[EDRPOU_FIELD]),
        })),
        source: 'company',
      };
    }

    for (const lead of data.leads.slice(0, MAX_LEADS)) {
      const { entity } = await this.uspacy.call(
        leadCompanyEndpoint(lead.id),
        undefined,
      );
      // the companies the owner linked to the lead during the call come first:
      // their cards have the EDRPOU; company_name is a title only
      const linked = (Array.isArray(entity.companies) ? entity.companies : [])
        .map((company) => ({ id: company.id, title: company.title?.trim() }))
        .filter((company) => company.title)
        .slice(0, MAX_SEARCH_COMPANIES);
      if (linked.length > 0) {
        const cards = await Promise.all(
          linked.map((company) =>
            this.uspacy.call(companyCardEndpoint(company.id), undefined),
          ),
        );
        return {
          companies: cards.map(({ entity: card }, index) => ({
            title: linked[index]!.title!,
            edrpou: edrpouOf(card[EDRPOU_FIELD]),
          })),
          source: 'lead',
        };
      }
      const title = entity.company_name?.trim();
      if (title) {
        return { companies: [{ title, edrpou: null }], source: 'lead' };
      }
    }
    return { companies: [], source: 'none' };
  }
}
