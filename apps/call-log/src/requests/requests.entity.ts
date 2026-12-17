import {
  Column,
  Entity,
  Index,
  OneToMany,
  PrimaryGeneratedColumn,
  type Relation,
} from 'typeorm';
import { Call } from '../calls/call.entity.js';
import { RequestManualField } from './request-manual-field.entity.js';

export enum RequestStatus {
  IN_PROGRESS = 'В роботі',
  TASK_CREATED = 'Поставлено задачу',
  DONE = 'Завершено',
  UNPROCESSED = 'Неопрацьовано',
}

// named SupportRequest to avoid clashing with the HTTP Request types
@Entity('requests')
export class SupportRequest {
  @PrimaryGeneratedColumn()
  id: number;

  // 'date' columns are plain 'YYYY-MM-DD' strings, with no time zone shifts
  @Column({ name: 'opened_at', type: 'date' })
  openedAt: string;

  @Column({ type: 'text', nullable: true })
  edrpou: string | null;

  @Column({ type: 'text' })
  summary: string;

  // open requests are looked up by the client's number
  @Index()
  @Column({ type: 'text' })
  contact: string;

  @Column({ type: 'text', nullable: true })
  type: string | null;

  @Column({ type: 'text' })
  responsible: string;

  @Column({
    type: 'simple-enum',
    enum: RequestStatus,
    default: RequestStatus.IN_PROGRESS,
  })
  status: RequestStatus;

  @Column({ name: 'closed_at', type: 'date', nullable: true })
  closedAt: string | null;

  // not null means the request needs review
  @Column({ name: 'review_reason', type: 'text', nullable: true })
  reviewReason: string | null;

  // set by the code, not @UpdateDateColumn: saving copied_at must not bump it
  @Column({ name: 'updated_at', type: 'datetime' })
  updatedAt: Date;

  @Column({ name: 'copied_at', type: 'datetime', nullable: true })
  copiedAt: Date | null;

  @OneToMany(() => RequestManualField, (manual) => manual.request)
  manualFields: Relation<RequestManualField[]>;

  @OneToMany(() => Call, (call) => call.request)
  calls: Relation<Call[]>;
}
