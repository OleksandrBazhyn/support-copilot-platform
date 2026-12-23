import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { DealProductsService } from './deal-products.service.js';
import { DocumentsService } from './documents.service.js';
import { idSchema, parse } from './parse.js';

const itemSchema = z.strictObject({
  product_id: z.number().int().positive(),
  price_kopecks: z.number().int().nonnegative(),
  quantity: z.number().int().positive().default(1),
});
const productsBody = z.strictObject({
  items: z.array(itemSchema).min(1).max(30),
});
const documentBody = z.strictObject({
  deal_id: z.number().int().positive(),
  template_id: z.number().int().positive(),
});
const funnelQuery = z.strictObject({ funnel_id: idSchema });
const funnelKind = z.enum(['deals', 'leads']);

@Controller()
export class DocumentsController {
  constructor(
    private readonly documents: DocumentsService,
    private readonly products: DealProductsService,
  ) {}

  @Get('products')
  catalogue() {
    return this.products.catalogue();
  }

  @Get('deals/:id/products')
  dealProducts(@Param('id') id: string) {
    return this.products.list(parse(idSchema, id));
  }

  @Post('deals/:id/products')
  @HttpCode(200)
  addDealProducts(@Param('id') id: string, @Body() body: unknown) {
    return this.products.add(
      parse(idSchema, id),
      parse(productsBody, body).items,
    );
  }

  @Get('documents/templates')
  templates(@Query() query: unknown) {
    return this.documents.templates(parse(funnelQuery, query).funnel_id);
  }

  @Post('documents')
  createDocument(@Body() body: unknown) {
    const b = parse(documentBody, body);
    return this.documents.create(b.deal_id, b.template_id);
  }

  @Get('documents/:id/files')
  documentFiles(@Param('id') id: string) {
    return this.documents.files(parse(idSchema, id));
  }

  @Delete('documents/:id')
  @HttpCode(204)
  removeDocument(@Param('id') id: string) {
    return this.documents.remove(parse(idSchema, id));
  }

  @Get('funnels/:kind')
  funnels(@Param('kind') kind: string) {
    return this.documents.funnels(parse(funnelKind, kind));
  }

  @Get('requisites')
  requisites() {
    return this.documents.requisites();
  }

  @Get('users')
  users() {
    return this.documents.users();
  }
}
