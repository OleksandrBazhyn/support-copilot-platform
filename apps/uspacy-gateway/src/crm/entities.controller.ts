import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { ENTITY_KINDS, type EntityKind } from '@support-copilot/uspacy-client';
import { z } from 'zod';
import { createSchema, updateSchema } from './entity-schemas.js';
import { EntitiesService } from './entities.service.js';
import { idSchema, parse } from './parse.js';

const kindSchema = z.enum(ENTITY_KINDS);
const kindOf = (value: unknown): EntityKind => {
  const result = kindSchema.safeParse(value);
  if (!result.success) throw new BadRequestException();
  return result.data;
};

// POST for a search: a phone, an e-mail or a code is personal data, and a
// URL ends up in access logs (as in D-61).
const edrpouBody = z.strictObject({
  edrpou: z.string().regex(/^(\d{8}|\d{10}|\d{12})$/),
});
const contactsBody = z.union([
  z.strictObject({ phone: z.string().regex(/^\d{12}$/) }),
  z.strictObject({ email: z.email() }),
]);

@Controller()
export class EntitiesController {
  constructor(private readonly entities: EntitiesService) {}

  @Post('search/companies')
  @HttpCode(200)
  searchCompanies(@Body() body: unknown) {
    return this.entities.companiesByEdrpou(parse(edrpouBody, body).edrpou);
  }

  @Post('search/contacts')
  @HttpCode(200)
  searchContacts(@Body() body: unknown) {
    return this.entities.contactsBy(parse(contactsBody, body));
  }

  @Get('entities/companies/:id/deals')
  dealsOfCompany(@Param('id') id: string) {
    return this.entities.dealsOfCompany(parse(idSchema, id));
  }

  @Get('entities/contacts/:id/leads')
  leadsOfContact(@Param('id') id: string) {
    return this.entities.leadsOfContact(parse(idSchema, id));
  }

  @Post('entities/:kind')
  create(@Param('kind') kind: string, @Body() body: unknown) {
    const k = kindOf(kind);
    return this.entities.create(k, parse(createSchema(k), body));
  }

  @Get('entities/:kind/:id')
  get(@Param('kind') kind: string, @Param('id') id: string) {
    return this.entities.get(kindOf(kind), parse(idSchema, id));
  }

  @Patch('entities/:kind/:id')
  update(
    @Param('kind') kind: string,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const k = kindOf(kind);
    return this.entities.update(
      k,
      parse(idSchema, id),
      parse(updateSchema(k), body),
    );
  }

  @Delete('entities/:kind/:id')
  @HttpCode(204)
  remove(@Param('kind') kind: string, @Param('id') id: string) {
    return this.entities.remove(kindOf(kind), parse(idSchema, id));
  }
}
