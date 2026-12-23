import { Injectable } from '@nestjs/common';
import {
  companiesByEdrpouEndpoint,
  EDRPOU_FIELD,
  searchByPhoneEndpoint,
  UspacyClient,
  type EntityKind,
} from '@support-copilot/uspacy-client';
import { edrpouOf } from '../companies/edrpou.js';
import { NotesService } from './notes.service.js';

export interface Target {
  entity: EntityKind;
  id: number;
}

export type Requisite = 'edrpou' | 'phone';

export interface FoundTarget extends Target {
  by: Requisite;
}

/** Companies that share one EDRPOU: the owner merges them in the CRM. */
export interface Duplicates {
  edrpou: string;
  companies: { id: number; title: string }[];
}

export interface Resolution {
  /** `found`: at least one card; the note goes to every one of `targets`. */
  result: 'found' | 'not_found';
  targets: FoundTarget[];
  /** Requisites that were given and found no card. */
  missing: Requisite[];
  /** Set only when more than one company has the EDRPOU. */
  duplicates?: Duplicates;
}

export interface WrittenNote {
  result: 'written' | 'not_found';
  notes: { target: FoundTarget; note_id: number }[];
  /** Cards whose write failed while another card's succeeded. */
  failed: FoundTarget[];
  missing: Requisite[];
  duplicates?: Duplicates;
}

/**
 * Which cards a call's note goes to (D-76). Two lookups, each gives at most
 * one card, and the note goes to both when they differ:
 * - by the phone: the first contact, else the first company, else the first
 *   lead (the order of the CRM search; the owner does not mind which of
 *   several is taken);
 * - by the EDRPOU: the first company with exactly this code, the most
 *   recently updated. More than one is reported in `duplicates`.
 * A requisite that finds nothing is listed in `missing`; the other one still
 * decides, so a lead without a card yet does not stop the company's note.
 */
@Injectable()
export class NoteTargetService {
  constructor(
    private readonly uspacy: UspacyClient,
    private readonly notes: NotesService,
  ) {}

  async resolve(by: { edrpou?: string; phone?: string }): Promise<Resolution> {
    const targets: FoundTarget[] = [];
    const missing: Requisite[] = [];
    let duplicates: Duplicates | undefined;

    if (by.phone !== undefined) {
      const target = await this.byPhone(by.phone);
      if (target) targets.push(target);
      else missing.push('phone');
    }
    if (by.edrpou !== undefined) {
      const { companies } = await this.byEdrpou(by.edrpou);
      if (companies.length === 0) missing.push('edrpou');
      else {
        targets.push({
          entity: 'companies',
          id: companies[0]!.id,
          by: 'edrpou',
        });
        if (companies.length > 1) {
          duplicates = { edrpou: by.edrpou, companies };
        }
      }
    }

    const seen = new Set<string>();
    const unique = targets.filter((target) => {
      const key = `${target.entity}:${target.id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return {
      result: unique.length > 0 ? 'found' : 'not_found',
      targets: unique,
      missing,
      ...(duplicates && { duplicates }),
    };
  }

  /**
   * Writes the note into every card `resolve` named. A card whose write fails
   * is listed in `failed` when another card got its note: the answer must not
   * be an error then, or a retry would write the first note again. When no
   * card got a note, the first error is thrown as it is.
   */
  async write(
    by: { edrpou?: string; phone?: string },
    message: string,
  ): Promise<WrittenNote> {
    const { result, targets, missing, duplicates } = await this.resolve(by);
    const rest = { missing, ...(duplicates && { duplicates }) };
    if (result === 'not_found') {
      return { result, notes: [], failed: [], ...rest };
    }
    const notes: WrittenNote['notes'] = [];
    const failed: FoundTarget[] = [];
    let firstError: unknown;
    for (const target of targets) {
      try {
        const note = await this.notes.create(
          { kind: target.entity, id: target.id },
          message,
        );
        notes.push({ target, note_id: note.id });
      } catch (error) {
        firstError ??= error;
        failed.push(target);
      }
    }
    if (notes.length === 0) throw firstError;
    return { result: 'written', notes, failed, ...rest };
  }

  private async byPhone(phone: string): Promise<FoundTarget | null> {
    const { data } = await this.uspacy.call(
      searchByPhoneEndpoint(phone),
      undefined,
    );
    const first =
      (data.contacts[0] && {
        entity: 'contacts' as const,
        id: data.contacts[0].id,
      }) ||
      (data.companies[0] && {
        entity: 'companies' as const,
        id: data.companies[0].id,
      }) ||
      (data.leads[0] && { entity: 'leads' as const, id: data.leads[0].id });
    return first ? { ...first, by: 'phone' } : null;
  }

  private async byEdrpou(
    edrpou: string,
  ): Promise<{ companies: { id: number; title: string }[] }> {
    const { data } = await this.uspacy.call(
      companiesByEdrpouEndpoint(edrpou),
      undefined,
    );
    // the search finds a substring: only the exact code counts (D-64)
    return {
      companies: data
        .filter((company) => edrpouOf(company[EDRPOU_FIELD]) === edrpou)
        .map((company) => ({
          id: company.id,
          title: typeof company.title === 'string' ? company.title : '',
        })),
    };
  }
}
