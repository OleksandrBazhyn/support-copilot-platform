import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ENTITY_KINDS } from '@support-copilot/uspacy-client';
import { z } from 'zod';
import { NoteTargetService } from './note-target.service.js';
import { NotesService } from './notes.service.js';
import { idSchema, parse } from './parse.js';

const ref = {
  entity: z.enum(ENTITY_KINDS),
  entity_id: z.number().int().positive(),
};
const message = z.string().min(1).max(20_000);

const createBody = z.strictObject({
  ...ref,
  message,
  notify_user_ids: z.array(z.number().int().positive()).max(20).optional(),
});
const updateBody = z.strictObject({
  ...ref,
  message,
  // Unix seconds of the stored note, as `GET /notes` gave it: an edit keeps it
  date: z.number().int().positive(),
});
// where a call's note goes: by the company code and/or the phone (personal
// data: in the body, not in the URL)
const requisites = {
  edrpou: z
    .string()
    .regex(/^(\d{8}|\d{10}|\d{12})$/)
    .optional(),
  phone: z
    .string()
    .regex(/^\d{12}$/)
    .optional(),
};
const hasRequisite = (b: { edrpou?: string; phone?: string }) =>
  b.edrpou !== undefined || b.phone !== undefined;
const resolveBody = z.strictObject(requisites).refine(hasRequisite);
const byRequisitesBody = z
  .strictObject({ ...requisites, message })
  .refine(hasRequisite);
// D-80: the notes the ticket already has, so a re-closed ticket edits them
const syncBody = z
  .strictObject({
    ...requisites,
    message,
    existing: z
      .array(
        z.strictObject({
          entity: z.enum(ENTITY_KINDS),
          entity_id: z.number().int().positive(),
          note_id: z.number().int().positive(),
        }),
      )
      .max(10)
      .default([]),
  })
  .refine(hasRequisite);
const listQuery = z.strictObject({
  entity: z.enum(ENTITY_KINDS),
  entity_id: z.coerce.number().int().positive(),
});

@Controller('notes')
export class NotesController {
  constructor(
    private readonly notes: NotesService,
    private readonly targets: NoteTargetService,
  ) {}

  @Post()
  create(@Body() body: unknown) {
    const b = parse(createBody, body);
    return this.notes.create(
      { kind: b.entity, id: b.entity_id },
      b.message,
      b.notify_user_ids,
    );
  }

  /** Which card the note would go to; nothing is written. */
  @Post('resolve')
  @HttpCode(200)
  resolve(@Body() body: unknown) {
    return this.targets.resolve(parse(resolveBody, body));
  }

  /** Finds the card by EDRPOU, else phone, and writes the note there. */
  @Post('by-requisites')
  @HttpCode(200)
  byRequisites(@Body() body: unknown) {
    const { message: text, ...by } = parse(byRequisitesBody, body);
    return this.targets.write(by, text);
  }

  /** Writes into each found card: edits the note it has there, else creates. */
  @Post('sync')
  @HttpCode(200)
  sync(@Body() body: unknown) {
    const { message: text, existing, ...by } = parse(syncBody, body);
    return this.targets.sync(by, text, existing);
  }

  @Get()
  list(@Query() query: unknown) {
    const q = parse(listQuery, query);
    return this.notes.list({ kind: q.entity, id: q.entity_id });
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() body: unknown) {
    const b = parse(updateBody, body);
    return this.notes.update(
      parse(idSchema, id),
      { kind: b.entity, id: b.entity_id },
      b.message,
      b.date,
    );
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Param('id') id: string) {
    return this.notes.remove(parse(idSchema, id));
  }
}
