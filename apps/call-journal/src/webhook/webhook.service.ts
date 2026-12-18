import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { z } from 'zod';
import { CallsService, type NewCall } from '../calls/calls.service.js';
import { normalizePhone } from '../calls/normalize-phone.js';
import type { Env } from '../config/env.validation.js';
import {
  CallDirection,
  type Prisma,
  ProcStatus,
} from '../generated/prisma/client.js';
import {
  callEndSchema,
  callIdSchema,
  participantsSchema,
  unitalkEventSchema,
} from './unitalk-payload.js';

const isExtension = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{3,6}$/.test(value);

// field names only: the values are personal data
const fieldNames = (error: z.ZodError): string =>
  error.issues.map((issue) => issue.path.join('.')).join(', ') || 'body';

@Injectable()
export class WebhookService {
  private readonly logger = new Logger(WebhookService.name);

  constructor(
    private readonly callsService: CallsService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async handle(body: unknown): Promise<void> {
    const { event } = this.parse(unitalkEventSchema, body);
    // TEST and other events are accepted but not stored
    if (event !== 'CALL_END') return;

    const { id } = this.parse(callIdSchema, body).call;
    // other operators' calls are not ours to keep (FR-3); 200 all the same
    if (this.isForeign(body)) {
      this.logger.log(`call ${id}: ignored (other operator)`);
      return;
    }
    const call = this.toCall(id, body);
    const created = await this.callsService.createIfNew(call);

    const outcome = call.error
      ? `${call.procStatus} (${call.error})`
      : 'queued';
    this.logger.log(`call ${id}: ${created ? outcome : 'duplicate'}`);
  }

  // Foreign only when our side of the call is known to hold other extensions.
  // Anything unclear is kept: UniTalk may never send it again.
  private isForeign(body: unknown): boolean {
    const { direction, from, to } = this.parse(participantsSchema, body).call;
    if (direction !== 'IN' && direction !== 'OUT') return false;

    const side = [direction === 'IN' ? to : from].flat();
    return (
      side.length > 0 &&
      side.every((item) => isExtension(item) && !this.isOurs(item))
    );
  }

  private isOurs(extension: string): boolean {
    return this.config
      .get('OPERATOR_EXTENSIONS', { infer: true })
      .includes(extension);
  }

  // Our call that has an id is always stored: UniTalk may never send it again.
  private toCall(unitalkCallId: string, body: unknown): NewCall {
    const rawPayload = body as Prisma.InputJsonObject;
    const failed = (reason: string): NewCall => ({
      unitalkCallId,
      rawPayload,
      // unreadable fields stay empty, the real values are in raw_payload
      startedAt: null,
      phone: null,
      direction: null,
      operator: null,
      durationSec: null,
      procStatus: ProcStatus.FAILED,
      error: `invalid payload: ${reason}`,
    });

    const result = callEndSchema.safeParse(body);
    if (!result.success) return failed(fieldNames(result.error));

    const { direction, from, to, date, secondsTalk } = result.data.call;
    const incoming = direction === CallDirection.IN;
    const operator = (incoming ? to : [from]).find((item) => this.isOurs(item));
    if (!operator) return failed('operator not recognized');

    const client = incoming ? from : to[0];
    // an outgoing call without a callee has no client to file it under
    if (!client) return failed('call.to');

    // a call between colleagues has no client
    const internal = isExtension(client);
    return {
      unitalkCallId,
      rawPayload,
      startedAt: date,
      // an unrecognized number is kept as is: better than losing the call
      phone: normalizePhone(client) ?? client,
      direction,
      operator,
      durationSec: secondsTalk,
      procStatus: internal ? ProcStatus.SKIPPED : ProcStatus.PENDING,
      error: internal ? 'internal call' : null,
    };
  }

  private parse<T extends z.ZodType>(schema: T, body: unknown): z.output<T> {
    const result = schema.safeParse(body);
    if (result.success) return result.data;

    this.logger.warn(`invalid payload: ${fieldNames(result.error)}`);
    throw new BadRequestException();
  }
}
