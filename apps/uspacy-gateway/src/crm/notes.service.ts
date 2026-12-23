import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createNoteEndpoint,
  deleteNoteEndpoint,
  getEntityEndpoint,
  listNotesEndpoint,
  noNotes,
  noteBodyFor,
  updateNoteEndpoint,
  UspacyClient,
  type EntityKind,
} from '@support-copilot/uspacy-client';
import type { Env } from '../config/env.validation.js';

export interface NoteRef {
  kind: EntityKind;
  id: number;
}

@Injectable()
export class NotesService {
  constructor(
    private readonly uspacy: UspacyClient,
    private readonly config: ConfigService<Env, true>,
  ) {}

  // the UI repeats the record's title in the note; it is read, not guessed
  private async target(ref: NoteRef, notifyUserIds?: number[]) {
    const record = await this.uspacy.call(
      getEntityEndpoint(ref.kind, ref.id),
      undefined,
    );
    const title = typeof record.title === 'string' ? record.title : '';
    return { ...ref, title, notifyUserIds };
  }

  async create(
    ref: NoteRef,
    message: string,
    notifyUserIds?: number[],
  ): Promise<{ id: number }> {
    const note = await this.uspacy.call(
      createNoteEndpoint,
      noteBodyFor(await this.target(ref, notifyUserIds), message),
    );
    return { id: note.id };
  }

  /**
   * An edit sends the note back as the web UI does: with its author (the
   * gateway's own user) and a date (the stored one, given by the caller).
   */
  async update(
    noteId: number,
    ref: NoteRef,
    message: string,
    date: number,
  ): Promise<{ id: number }> {
    const authorId = this.config.get('USPACY_OWNER_ID', { infer: true });
    const note = await this.uspacy.call(
      updateNoteEndpoint(noteId),
      noteBodyFor(await this.target(ref), message, {
        id: noteId,
        authorId,
        date,
      }),
    );
    return { id: note.id };
  }

  /** The newest notes of a card, with the stored `date` an edit needs. */
  async list(
    ref: NoteRef,
    size?: number,
  ): Promise<{
    notes: { id: number; message: string | null; date: number | null }[];
  }> {
    const { data } = await this.uspacy.call(
      listNotesEndpoint(ref.kind, ref.id, size),
      undefined,
    );
    return {
      notes: data.map((note) => ({
        id: note.id,
        message: note.message ?? null,
        date: note.date ?? null,
      })),
    };
  }

  async remove(noteId: number): Promise<void> {
    await this.uspacy.call(deleteNoteEndpoint(noteId), noNotes);
  }
}
