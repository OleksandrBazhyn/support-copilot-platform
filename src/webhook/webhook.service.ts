import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import type { z } from 'zod';
import { ProcStatus } from '../calls/call.entity.js';
import { CallsService, type NewCall } from '../calls/calls.service.js';
import { normalizePhone } from '../calls/normalize-phone.js';
import {
  callEndSchema,
  callIdSchema,
  unitalkEventSchema,
} from './unitalk-payload.js';

// field names only: the values are personal data
const fieldNames = (error: z.ZodError): string =>
  error.issues.map((issue) => issue.path.join('.')).join(', ') || 'body';

@Injectable()
export class WebhookService {
  private readonly logger = new Logger(WebhookService.name);

  constructor(private readonly callsService: CallsService) {}

  async handle(body: unknown): Promise<void> {
    const { event } = this.parse(unitalkEventSchema, body);
    // TEST and other events are accepted but not stored
    if (event !== 'CALL_END') return;

    const { id } = this.parse(callIdSchema, body).call;
    const call = this.toCall(id, body);
    const created = await this.callsService.createIfNew(call);

    const outcome = call.error
      ? `${call.procStatus} (${call.error})`
      : 'queued';
    this.logger.log(`call ${id}: ${created ? outcome : 'duplicate'}`);
  }

  // A call that has an id is always stored: UniTalk may never send it again.
  private toCall(unitalkCallId: string, body: unknown): NewCall {
    const rawPayload = body as Record<string, unknown>;
    const result = callEndSchema.safeParse(body);
    if (!result.success) {
      return {
        unitalkCallId,
        rawPayload,
        // placeholders, the real values stay in raw_payload
        startedAt: new Date(),
        phone: '',
        durationSec: 0,
        procStatus: ProcStatus.FAILED,
        error: `invalid payload: ${fieldNames(result.error)}`,
      };
    }

    const { call } = result.data;
    const stored: NewCall = {
      unitalkCallId,
      rawPayload,
      startedAt: call.date,
      // an unrecognized number is kept as is: better than losing the call
      phone: normalizePhone(call.from) ?? call.from,
      durationSec: call.secondsTalk,
      procStatus: ProcStatus.PENDING,
      error: null,
    };
    // `from` is the client for incoming calls only; an outgoing payload has
    // not been seen yet, so it must not be matched to a request by number
    if (call.direction === 'OUT') {
      stored.procStatus = ProcStatus.SKIPPED;
      stored.error = 'outgoing call: format not verified';
    }
    return stored;
  }

  private parse<T extends z.ZodType>(schema: T, body: unknown): z.output<T> {
    const result = schema.safeParse(body);
    if (result.success) return result.data;

    this.logger.warn(`invalid payload: ${fieldNames(result.error)}`);
    throw new BadRequestException();
  }
}
