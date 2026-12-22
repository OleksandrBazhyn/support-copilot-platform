import { Module } from '@nestjs/common';
import { UspacyModule } from '../uspacy/uspacy.module.js';
import { DealsController } from './deals.controller.js';
import { DealsService } from './deals.service.js';

@Module({
  imports: [UspacyModule],
  controllers: [DealsController],
  providers: [DealsService],
})
export class DealsModule {}
