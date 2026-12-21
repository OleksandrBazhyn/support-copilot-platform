import type { CompanyOption } from './llm.provider.js';

export const COMPANIES_PROVIDER = Symbol('COMPANIES_PROVIDER');

export interface CompaniesProvider {
  /**
   * The companies of the client with this normalized phone (D-61), at most 20.
   * The gateway or Uspacy being unreachable throws `CompaniesUnavailableError`
   * (the call waits); any other failure throws `ProcessingError` (an attempt).
   */
  companiesByPhone(phone: string): Promise<CompanyOption[]>;
}
