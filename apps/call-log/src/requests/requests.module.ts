import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RequestManualField } from './request-manual-field.entity.js';
import { SupportRequest } from './requests.entity.js';

@Module({
  imports: [TypeOrmModule.forFeature([SupportRequest, RequestManualField])],
})
export class RequestsModule {}
