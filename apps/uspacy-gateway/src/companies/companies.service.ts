import { BadRequestException, Injectable } from '@nestjs/common';
import {
  contactCompaniesEndpoint,
  EDRPOU_FIELD,
  leadCompanyEndpoint,
  searchByPhoneEndpoint,
  UspacyClient,
} from '@support-copilot/uspacy-client';

/** Contacts asked for companies; more would only multiply requests (D-61). */
export const MAX_CONTACTS = 3;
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
// EDRPOU is 8 digits, IPN 10; the field also holds free text
const EDRPOU = /^(\d{8}|\d{10})$/;

@Injectable()
export class CompaniesService {
  constructor(private readonly uspacy: UspacyClient) {}

  /**
   * Companies of the contacts found by phone, else the companies the search
   * itself found, else the company named on the first lead. Nothing but title and EDRPOU leaves the gateway. The phone and
   * the titles are personal data: they are never put into an error or a log.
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
      return { companies, source: 'contact' };
    }

    // no contact: a company found by the phone itself has a title only
    // (its card is not read, so there is no EDRPOU)
    if (data.companies.length > 0) {
      const seen = new Set<number>();
      const companies: CompanyByPhone[] = [];
      for (const company of data.companies) {
        if (seen.has(company.id)) continue;
        seen.add(company.id);
        companies.push({ title: company.title, edrpou: null });
      }
      return { companies, source: 'company' };
    }

    for (const lead of data.leads.slice(0, MAX_LEADS)) {
      const { entity } = await this.uspacy.call(
        leadCompanyEndpoint(lead.id),
        undefined,
      );
      const title = entity.company_name?.trim();
      if (title) {
        return { companies: [{ title, edrpou: null }], source: 'lead' };
      }
    }
    return { companies: [], source: 'none' };
  }
}

const edrpouOf = (value: string | null | undefined): string | null => {
  const code = value?.trim();
  return code !== undefined && EDRPOU.test(code) ? code : null;
};
