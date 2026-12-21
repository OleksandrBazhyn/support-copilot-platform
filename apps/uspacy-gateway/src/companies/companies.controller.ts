import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import {
  CompaniesService,
  type CompaniesByPhone,
} from './companies.service.js';

// POST, not GET: the phone is a personal datum and must stay out of the URL,
// which ends up in access logs.
@Controller('companies-by-phone')
export class CompaniesController {
  constructor(private readonly companiesService: CompaniesService) {}

  // `unknown`: the body is not trusted, the service checks the phone
  @Post()
  @HttpCode(200)
  byPhone(@Body('phone') phone: unknown): Promise<CompaniesByPhone> {
    return this.companiesService.byPhone(phone);
  }
}
