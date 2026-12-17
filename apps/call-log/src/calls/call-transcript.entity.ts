import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  OneToOne,
  PrimaryColumn,
  type Relation,
} from 'typeorm';
import { Call } from './call.entity.js';

// kept apart from calls so the text is loaded only on demand (FR-21)
@Entity('call_transcripts')
export class CallTranscript {
  @PrimaryColumn({ name: 'call_id', type: 'integer' })
  callId: number;

  @OneToOne(() => Call, (call) => call.transcript, {
    nullable: false,
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'call_id' })
  call: Relation<Call>;

  @Column({ type: 'text' })
  text: string;

  @CreateDateColumn({ name: 'created_at', type: 'datetime' })
  createdAt: Date;
}
