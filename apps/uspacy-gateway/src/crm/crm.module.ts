import { Module } from '@nestjs/common';
import { UspacyModule } from '../uspacy/uspacy.module.js';
import { DealProductsService } from './deal-products.service.js';
import { DocumentsController } from './documents.controller.js';
import { DocumentsService } from './documents.service.js';
import { EntitiesController } from './entities.controller.js';
import { EntitiesService } from './entities.service.js';
import { NoteTargetService } from './note-target.service.js';
import { NotesController } from './notes.controller.js';
import { NotesService } from './notes.service.js';

@Module({
  imports: [UspacyModule],
  controllers: [EntitiesController, NotesController, DocumentsController],
  providers: [
    EntitiesService,
    NotesService,
    NoteTargetService,
    DocumentsService,
    DealProductsService,
  ],
})
export class CrmModule {}
