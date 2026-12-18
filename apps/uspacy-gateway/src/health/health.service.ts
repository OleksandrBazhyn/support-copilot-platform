import { Injectable, Logger } from '@nestjs/common';
import {
  UspacyClient,
  type UspacyHealth,
} from '@support-copilot/uspacy-client';

/** The report is one word: no token, no address, no error text. */
export interface HealthReport {
  status: UspacyHealth['status'];
}

// `health()` makes a real request to Uspacy, and the route is open: this
// keeps anyone who can reach the port from turning it into a stream of them.
const CACHE_MS = 10_000;

// A rejected login repeats a sign-in with the gateway's password on every
// refresh, and Uspacy may lock the account. A rejected login lasts until
// someone fixes the password or unlocks the account, so asking again sooner
// buys nothing.
const AUTH_FAILED_CACHE_MS = 60_000;

// The whole check, sign-in and refresh included: the client gives each of
// them 30 s, and a monitor will not wait that long for an answer. Longer than
// the 10 s of the health request itself, so that one slow request reports its
// own timeout and this one only catches a stalled sign-in.
const CHECK_TIMEOUT_MS = 15_000;

@Injectable()
export class HealthService {
  private readonly logger = new Logger(HealthService.name);
  private cached: { until: number; report: HealthReport } | undefined;
  /** The check in flight: calls that arrive meanwhile wait for it. */
  private checking: Promise<HealthReport> | undefined;
  /**
   * The request to Uspacy itself. It outlives a check that timed out, so a
   * stalled Uspacy gets one request at a time, not one more every 10 s.
   */
  private request: Promise<UspacyHealth> | undefined;
  /** What was logged last: the status and why. */
  private last: { status: UspacyHealth['status']; detail?: string } | undefined;

  constructor(private readonly uspacy: UspacyClient) {}

  check(): Promise<HealthReport> {
    if (this.cached && Date.now() < this.cached.until) {
      return Promise.resolve(this.cached.report);
    }
    this.checking ??= this.refresh().finally(() => {
      this.checking = undefined;
    });
    return this.checking;
  }

  private async refresh(): Promise<HealthReport> {
    this.request ??= this.uspacy.health().finally(() => {
      this.request = undefined;
    });
    const health = await this.withTimeout(this.request);
    this.noteChange(health);
    const report = { status: health.status };
    const ttl =
      health.status === 'auth_failed' ? AUTH_FAILED_CACHE_MS : CACHE_MS;
    this.cached = { until: Date.now() + ttl, report };
    return report;
  }

  // `health()` never throws: a failure is a status. A check that stalls is
  // `unavailable`; the call itself is left to finish on its own.
  private withTimeout(check: Promise<UspacyHealth>): Promise<UspacyHealth> {
    let timer: NodeJS.Timeout | undefined;
    const stalled = new Promise<UspacyHealth>((resolve) => {
      timer = setTimeout(
        () =>
          resolve({
            status: 'unavailable',
            detail: `no answer in ${CHECK_TIMEOUT_MS} ms`,
          }),
        CHECK_TIMEOUT_MS,
      );
    });
    return Promise.race([check, stalled]).finally(() => clearTimeout(timer));
  }

  // only a change is logged: an outage must not write a line every 10 s, but a
  // new cause (503, then a timeout) is news
  private noteChange({ status, detail }: UspacyHealth): void {
    if (this.last?.status === status && this.last.detail === detail) return;
    const recovered = status === 'ok' && this.last !== undefined;
    this.last = { status, detail };
    if (status !== 'ok') {
      // the detail holds an endpoint and a status, safe to log
      this.logger.warn(`Uspacy is ${status}${detail ? ` (${detail})` : ''}`);
    } else if (recovered) {
      this.logger.log('Uspacy is available again');
    }
  }
}
