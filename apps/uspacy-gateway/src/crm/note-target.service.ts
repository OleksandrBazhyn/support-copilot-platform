import { Injectable } from '@nestjs/common';
import {
  companiesByEdrpouEndpoint,
  contactCompaniesEndpoint,
  EDRPOU_FIELD,
  searchByPhoneEndpoint,
  UspacyClient,
  type EntityKind,
} from '@support-copilot/uspacy-client';
import { edrpouOf } from '../companies/edrpou.js';
import { MAX_CONTACTS } from '../companies/companies.service.js';
import { NotesService } from './notes.service.js';

export interface Target {
  entity: EntityKind;
  id: number;
}

export type Resolution =
  | { result: 'found'; target: Target; by: 'edrpou' | 'phone' }
  | { result: 'ambiguous'; candidates: Target[] }
  | { result: 'not_found' };

export type WrittenNote =
  | { result: 'written'; target: Target; note_id: number }
  | Exclude<Resolution, { result: 'found' }>;

const unique = (targets: Target[]): Target[] => {
  const seen = new Set<string>();
  return targets.filter((target) => {
    const key = `${target.entity}:${target.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

/**
 * Which card a call's note goes to. The company comes first: by EDRPOU (when
 * a code is given and no company has it, that is `not_found`), else by the companies of the contacts the phone belongs to, then the contact
 * itself, then a lead. Two cards at the same step are not guessed between:
 * the answer is `ambiguous` with the candidates and nothing is written, since
 * a note in the wrong company's card is worse than a missing one (D-62).
 */
@Injectable()
export class NoteTargetService {
  constructor(
    private readonly uspacy: UspacyClient,
    private readonly notes: NotesService,
  ) {}

  async resolve(by: { edrpou?: string; phone?: string }): Promise<Resolution> {
    if (by.edrpou !== undefined) {
      const { data } = await this.uspacy.call(
        companiesByEdrpouEndpoint(by.edrpou),
        undefined,
      );
      const exact = data
        .filter((company) => edrpouOf(company[EDRPOU_FIELD]) === by.edrpou)
        .map((company): Target => ({ entity: 'companies', id: company.id }));
      // a code that no company has is not replaced by the phone's card: the
      // two would disagree and the note could land in a stranger's company
      // several companies with one code: the first, the most recently updated
      // (owner's rule); the phone path below still refuses to choose
      return exact.length > 0
        ? { result: 'found', target: exact[0]!, by: 'edrpou' }
        : { result: 'not_found' };
    }
    if (by.phone !== undefined) return this.byPhone(by.phone);
    return { result: 'not_found' };
  }

  async write(
    by: { edrpou?: string; phone?: string },
    message: string,
  ): Promise<WrittenNote> {
    const resolution = await this.resolve(by);
    if (resolution.result !== 'found') return resolution;
    const note = await this.notes.create(
      { kind: resolution.target.entity, id: resolution.target.id },
      message,
    );
    return { result: 'written', target: resolution.target, note_id: note.id };
  }

  private async byPhone(phone: string): Promise<Resolution> {
    const { data } = await this.uspacy.call(
      searchByPhoneEndpoint(phone),
      undefined,
    );
    // more contacts than are looked at: their companies are unseen, so one
    // company among the first few proves nothing
    if (data.contacts.length > MAX_CONTACTS) {
      return {
        result: 'ambiguous',
        candidates: data.contacts.map((c): Target => ({
          entity: 'contacts',
          id: c.id,
        })),
      };
    }
    const contacts = data.contacts;
    const companies = unique([
      ...data.companies.map((c): Target => ({ entity: 'companies', id: c.id })),
      ...(
        await Promise.all(
          contacts.map((contact) =>
            this.uspacy.call(contactCompaniesEndpoint(contact.id), undefined),
          ),
        )
      ).flatMap((list) =>
        list.data.map((c): Target => ({ entity: 'companies', id: c.id })),
      ),
    ]);
    // the first step with any card decides; two cards in it are not picked from
    for (const step of [
      companies,
      contacts.map((c): Target => ({ entity: 'contacts', id: c.id })),
      data.leads.map((l): Target => ({ entity: 'leads', id: l.id })),
    ]) {
      const outcome = this.pick(unique(step), 'phone');
      if (outcome.result !== 'not_found') return outcome;
    }
    return { result: 'not_found' };
  }

  private pick(targets: Target[], by: 'edrpou' | 'phone'): Resolution {
    if (targets.length === 0) return { result: 'not_found' };
    if (targets.length === 1) {
      return { result: 'found', target: targets[0]!, by };
    }
    return { result: 'ambiguous', candidates: targets };
  }
}
