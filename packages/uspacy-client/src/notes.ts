import { z } from 'zod';
import { defineEndpoint } from './endpoint.js';
import type { EntityKind } from './crm.js';

// A note in a CRM card is a comment of the comments service. The web UI
// (HAR, 23.12.2026) names the entity in the singular and repeats the record
// as `rootParent`, which the notification context uses.

const READ_TIMEOUT_MS = 15_000;
const WRITE_TIMEOUT_MS = 30_000;

const NOTE_ENTITY: Record<EntityKind, string> = {
  companies: 'company',
  contacts: 'contact',
  leads: 'lead',
  deals: 'deal',
};

const people = z.object({
  users: z.array(z.number().int()),
  departments: z.array(z.number().int()),
  groups: z.array(z.number().int()),
});

const noteBody = z.object({
  entityType: z.string(),
  entityId: z.number().int(),
  message: z.string().min(1),
  mentioned: people,
  notify: people,
  rootParent: z.object({
    type: z.literal('entity_crm'),
    service: z.literal('crm'),
    table_name: z.string(),
    data: z.object({ id: z.number().int(), title: z.string() }),
  }),
  // editing sends the stored note back as the UI does
  id: z.number().int().optional(),
  authorId: z.number().int().optional(),
  date: z.number().int().optional(),
  activityType: z.literal('note').optional(),
});

const note = z.looseObject({
  id: z.number().int(),
  entityId: z.number().int().optional(),
  message: z.string().optional(),
  // Unix seconds; an edit sends it back (see `noteBodyFor`)
  date: z.number().int().optional(),
});

export interface NoteTarget {
  kind: EntityKind;
  id: number;
  title: string;
  notifyUserIds?: number[];
}

/** The body of a new note or of an edit; `edit` adds what the UI echoes. */
export const noteBodyFor = (
  target: NoteTarget,
  message: string,
  edit?: { id: number; authorId: number; date: number },
): z.input<typeof noteBody> => ({
  entityType: NOTE_ENTITY[target.kind],
  entityId: Math.trunc(target.id),
  message,
  mentioned: { users: [], departments: [], groups: [] },
  notify: {
    users: target.notifyUserIds ?? [],
    departments: [],
    groups: [],
  },
  rootParent: {
    type: 'entity_crm',
    service: 'crm',
    table_name: target.kind,
    data: { id: Math.trunc(target.id), title: target.title },
  },
  ...(edit && { ...edit, activityType: 'note' as const }),
});

export const createNoteEndpoint = defineEndpoint({
  name: 'create_note',
  method: 'POST',
  path: '/comments/v1/comments/',
  body: noteBody,
  response: note,
  timeoutMs: WRITE_TIMEOUT_MS,
});

export const updateNoteEndpoint = (noteId: number) =>
  defineEndpoint({
    name: 'update_note',
    method: 'PATCH',
    path: `/comments/v1/comments/${Math.trunc(noteId)}`,
    body: noteBody,
    response: note,
    timeoutMs: WRITE_TIMEOUT_MS,
  });

/** The UI sends the people lists with a delete; nobody is notified here. */
export const deleteNoteEndpoint = (noteId: number) =>
  defineEndpoint({
    name: 'delete_note',
    method: 'DELETE',
    path: `/comments/v1/comments/${Math.trunc(noteId)}`,
    body: z.object({ mentioned: people, notify: people }),
    response: z.unknown().transform(() => undefined),
    timeoutMs: WRITE_TIMEOUT_MS,
  });

export const noNotes = {
  mentioned: { users: [], departments: [], groups: [] },
  notify: { users: [], departments: [], groups: [] },
};

export const listNotesEndpoint = (kind: EntityKind, id: number, size = 20) => {
  const query = new URLSearchParams({
    entityType: NOTE_ENTITY[kind],
    entityId: String(Math.trunc(id)),
    list: String(size),
  });
  return defineEndpoint({
    name: 'list_notes',
    method: 'GET',
    path: `/comments/v1/comments?${query}`,
    body: z.undefined(),
    response: z.looseObject({ data: z.array(note) }),
    timeoutMs: READ_TIMEOUT_MS,
  });
};
