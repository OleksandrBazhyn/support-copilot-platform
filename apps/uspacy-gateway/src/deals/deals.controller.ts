import { BadRequestException, Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import { DealsService } from './deals.service.js';

// a real calendar day; a time, a second date or another parameter is refused
const querySchema = z.strictObject({ date: z.iso.date() });

@Controller('deals')
export class DealsController {
  constructor(private readonly dealsService: DealsService) {}

  // `unknown`: the query is not trusted; the schema checks it
  @Get('created-count')
  async createdCount(
    @Query() query: unknown,
  ): Promise<{ date: string; count: number }> {
    const parsed = querySchema.safeParse(query);
    if (!parsed.success) throw new BadRequestException();
    const { date } = parsed.data;
    return { date, count: await this.dealsService.createdOn(date) };
  }
}
