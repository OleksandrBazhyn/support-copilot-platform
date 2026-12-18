import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.validation.js';
import { PrismaService } from '../prisma/prisma.service.js';

// Whisper answers /health at once, even before its model is loaded
const WHISPER_TIMEOUT_MS = 2_000;

export interface HealthReport {
  // depends on the database only: Whisper is a spare (D-12), Uspacy is
  // checked by the gateway (D-26, D-48)
  status: 'ok' | 'error';
  db: 'up' | 'down';
  whisper: 'disabled' | 'up' | 'down';
}

// The report holds three words and nothing else: no address, no error text.
@Injectable()
export class HealthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async check(): Promise<HealthReport> {
    const [db, whisper] = await Promise.all([this.db(), this.whisper()]);
    return { status: db === 'up' ? 'ok' : 'error', db, whisper };
  }

  private async db(): Promise<HealthReport['db']> {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return 'up';
    } catch {
      return 'down';
    }
  }

  private async whisper(): Promise<HealthReport['whisper']> {
    const base = this.config.get('WHISPER_URL', { infer: true });
    if (!base) return 'disabled';
    try {
      const response = await fetch(new URL('/health', base), {
        signal: AbortSignal.timeout(WHISPER_TIMEOUT_MS),
      });
      // the body is empty and unused: release the connection
      await response.body?.cancel();
      return response.ok ? 'up' : 'down';
    } catch {
      return 'down';
    }
  }
}
