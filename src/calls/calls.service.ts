import {
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import { Call } from './call.entity.js';

export type NewCall = Pick<
  Call,
  | 'unitalkCallId'
  | 'startedAt'
  | 'phone'
  | 'durationSec'
  | 'rawPayload'
  | 'procStatus'
  | 'error'
>;

// the driver code or the class name; neither holds personal data
const errorCode = (error: unknown): string => {
  if (error instanceof QueryFailedError) {
    return String((error.driverError as { code?: unknown }).code);
  }
  return error instanceof Error ? error.constructor.name : 'unknown';
};

@Injectable()
export class CallsService {
  private readonly logger = new Logger(CallsService.name);

  constructor(
    @InjectRepository(Call) private readonly calls: Repository<Call>,
  ) {}

  // The unique index, not a prior SELECT, rejects duplicates (FR-2):
  // two simultaneous webhooks cannot both pass it.
  async createIfNew(call: NewCall): Promise<boolean> {
    try {
      await this.calls.save(this.calls.create(call));
      return true;
    } catch (error) {
      const code = errorCode(error);
      if (code === 'SQLITE_CONSTRAINT_UNIQUE') return false;

      // never rethrow as is: the query parameters hold the phone and the
      // recording link, and Nest would print them
      this.logger.error(`call ${call.unitalkCallId}: not saved (${code})`);
      throw new InternalServerErrorException();
    }
  }
}
