import {
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  type Relation,
} from 'typeorm';
import { SupportRequest } from './requests.entity.js';

// fields editable in the UI (FR-19)
export enum ManualField {
  EDRPOU = 'edrpou',
  SUMMARY = 'summary',
  TYPE = 'type',
  STATUS = 'status',
  RESPONSIBLE = 'responsible',
  CLOSED_AT = 'closed_at',
}

// one row per hand-edited field, which the LLM must not overwrite (FR-17)
@Entity('request_manual_fields')
export class RequestManualField {
  @PrimaryColumn({ name: 'request_id', type: 'integer' })
  requestId: number;

  @PrimaryColumn({ type: 'simple-enum', enum: ManualField })
  field: ManualField;

  @ManyToOne(() => SupportRequest, (request) => request.manualFields, {
    nullable: false,
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'request_id' })
  request: Relation<SupportRequest>;
}
