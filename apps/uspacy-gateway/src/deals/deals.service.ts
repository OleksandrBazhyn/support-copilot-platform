import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createdDealsCountEndpoint,
  UspacyClient,
} from '@support-copilot/uspacy-client';
import type { Env } from '../config/env.validation.js';
import { kyivDayRange } from './kyiv-day.js';

@Injectable()
export class DealsService {
  constructor(
    private readonly uspacy: UspacyClient,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /**
   * How many deals the configured owner created on a Kyiv calendar day
   * (`YYYY-MM-DD`, already checked). Only the number leaves the gateway.
   */
  async createdOn(date: string): Promise<number> {
    const { from, to } = kyivDayRange(date);
    const ownerId = this.config.get('USPACY_OWNER_ID', { infer: true });
    const { meta } = await this.uspacy.call(
      createdDealsCountEndpoint(ownerId, from, to),
      undefined,
    );
    return meta.total;
  }
}
