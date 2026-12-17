import {
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { type Call, Prisma, ProcStatus } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

export type NewCall = Pick<
  Prisma.CallCreateInput,
  | 'unitalkCallId'
  | 'startedAt'
  | 'phone'
  | 'direction'
  | 'operator'
  | 'durationSec'
  | 'rawPayload'
  | 'procStatus'
  | 'error'
>;

// the Prisma error code or the class name; neither holds personal data
const errorCode = (error: unknown): string => {
  if (error instanceof Prisma.PrismaClientKnownRequestError) return error.code;
  return error instanceof Error ? error.constructor.name : 'unknown';
};

// TEL-1.6: the transitions below are still to be moved to Prisma. The
// signatures are what ProcessingService and WebhookService call.
@Injectable()
export class CallsService {
  private readonly logger = new Logger(CallsService.name);

  constructor(private readonly prisma: PrismaService) {}

  // The unique index, not a prior SELECT, rejects duplicates (FR-2):
  // two simultaneous webhooks cannot both pass it.
  async createIfNew(call: NewCall): Promise<boolean> {
    try {
      await this.prisma.call.create({ data: call });
      return true;
    } catch (error) {
      const code = errorCode(error);
      if (code === 'P2002') return false;

      // never rethrow as is: the query parameters hold the phone and the
      // recording link, and Nest would print them
      this.logger.error(`call ${call.unitalkCallId}: not saved (${code})`);
      throw new InternalServerErrorException();
    }
  }

  // takes the oldest due call, pending → transcribing; null when the queue
  // is empty (FR-5)
  async claimNext(operators: string[], now = new Date()): Promise<Call | null> {
    // rows stored before the operator filter existed must never be processed
    const pending = {
      procStatus: ProcStatus.PENDING,
      operator: { in: operators },
    };
    const call = await this.prisma.call.findFirst({
      where: {
        ...pending,
        OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
      },
      orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }],
    });
    if (!call) return null;

    const claim = {
      procStatus: ProcStatus.TRANSCRIBING,
      processingStartedAt: now,
    };
    // conditional on `pending`: whoever claimed it between the two queries wins
    const { count } = await this.prisma.call.updateMany({
      where: { id: call.id, ...pending },
      data: claim,
    });
    return count === 1 ? { ...call, ...claim } : null;
  }

  // TEL-1.6
  releaseStale(_now = new Date()): Promise<number> {
    throw new Error('TEL-1.6: not implemented');
  }

  // TEL-1.6
  retryLater(_call: Call, _reason: string, _now = new Date()): Promise<void> {
    throw new Error('TEL-1.6: not implemented');
  }

  // TEL-1.6
  complete(_call: Call, _text: string, _now = new Date()): Promise<void> {
    throw new Error('TEL-1.6: not implemented');
  }

  // TEL-1.6
  skip(_call: Call, _reason: string, _now = new Date()): Promise<void> {
    throw new Error('TEL-1.6: not implemented');
  }

  // TEL-1.6
  postpone(_call: Call, _reason: string, _now = new Date()): Promise<void> {
    throw new Error('TEL-1.6: not implemented');
  }
}
