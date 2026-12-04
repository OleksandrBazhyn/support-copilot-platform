import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToOne,
  PrimaryGeneratedColumn,
  type Relation,
} from 'typeorm';
import { SupportRequest } from '../requests/requests.entity.js';
import { CallTranscript } from './call-transcript.entity.js';

export enum ProcStatus {
  PENDING = 'pending',
  PROCESSING = 'processing',
  DONE = 'done',
  SKIPPED = 'skipped',
  FAILED = 'failed',
}

export enum MatchConfidence {
  HIGH = 'high',
  LOW = 'low',
}

export enum CallDirection {
  IN = 'IN',
  OUT = 'OUT',
}

@Entity('calls')
// the worker polls for the next pending call
@Index(['procStatus', 'nextAttemptAt'])
export class Call {
  @PrimaryGeneratedColumn()
  id: number;

  // unique: a repeated webhook must not create a duplicate (FR-2)
  @Column({ name: 'unitalk_call_id', type: 'text', unique: true })
  unitalkCallId: string;

  @Column({ name: 'started_at', type: 'datetime' })
  startedAt: Date;

  // the client's number, whoever called whom
  @Column({ type: 'text' })
  phone: string;

  // null when the payload could not be read
  @Column({ type: 'simple-enum', enum: CallDirection, nullable: true })
  direction: CallDirection | null;

  // our side of the call: the internal extension
  @Column({ type: 'text', nullable: true })
  operator: string | null;

  @Column({ name: 'transferred_to', type: 'text', nullable: true })
  transferredTo: string | null;

  @Column({ name: 'duration_sec', type: 'integer' })
  durationSec: number;

  @Column({ name: 'raw_payload', type: 'simple-json' })
  rawPayload: Record<string, unknown>;

  @Column({
    name: 'proc_status',
    type: 'simple-enum',
    enum: ProcStatus,
    default: ProcStatus.PENDING,
  })
  procStatus: ProcStatus;

  @Column({ type: 'integer', default: 0 })
  attempts: number;

  @Column({ type: 'text', nullable: true })
  error: string | null;

  @Column({ name: 'is_technical', type: 'boolean', nullable: true })
  isTechnical: boolean | null;

  @Column({ name: 'call_summary', type: 'text', nullable: true })
  callSummary: string | null;

  @Index()
  @ManyToOne(() => SupportRequest, (request) => request.calls, {
    nullable: true,
    onDelete: 'SET NULL',
  })
  @JoinColumn({ name: 'request_id' })
  request: Relation<SupportRequest> | null;

  @Column({
    name: 'match_confidence',
    type: 'simple-enum',
    enum: MatchConfidence,
    nullable: true,
  })
  matchConfidence: MatchConfidence | null;

  @Column({ name: 'processed_at', type: 'datetime', nullable: true })
  processedAt: Date | null;

  @Column({ name: 'processing_started_at', type: 'datetime', nullable: true })
  processingStartedAt: Date | null;

  @Column({ name: 'next_attempt_at', type: 'datetime', nullable: true })
  nextAttemptAt: Date | null;

  @OneToOne(() => CallTranscript, (transcript) => transcript.call)
  transcript: Relation<CallTranscript> | null;
}
