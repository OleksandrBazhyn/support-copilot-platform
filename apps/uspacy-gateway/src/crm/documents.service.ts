import { Injectable } from '@nestjs/common';
import {
  createDocumentEndpoint,
  deleteDocumentEndpoint,
  documentFilesEndpoint,
  documentTemplatesEndpoint,
  entityTablesEndpoint,
  funnelsEndpoint,
  requisitesEndpoint,
  usersEndpoint,
  UspacyClient,
  UspacyContractError,
} from '@support-copilot/uspacy-client';

@Injectable()
export class DocumentsService {
  constructor(private readonly uspacy: UspacyClient) {}

  /** Templates a deal funnel offers (the web UI asks the same way). */
  async templates(funnelId: number) {
    const { data: tables } = await this.uspacy.call(
      entityTablesEndpoint,
      undefined,
    );
    const deals = tables.find((table) => table.table_name === 'deals');
    // the table is there on every portal; its absence is a broken contract
    if (!deals) {
      throw new UspacyContractError('entity_tables', 'no deals table');
    }
    const { data } = await this.uspacy.call(
      documentTemplatesEndpoint(deals.id, funnelId),
      undefined,
    );
    return {
      templates: data.map((template) => ({
        id: template.id,
        name: template.name,
      })),
    };
  }

  /** Builds the document from the template; Uspacy fills it from the deal. */
  async create(dealId: number, templateId: number) {
    const document = await this.uspacy.call(createDocumentEndpoint, {
      entity_type: 'deals',
      entity_id: dealId,
      template_id: templateId,
    });
    return {
      id: document.id,
      name: document.name ?? null,
      number: document.number ?? null,
    };
  }

  async files(documentId: number) {
    const { data } = await this.uspacy.call(
      documentFilesEndpoint(documentId),
      undefined,
    );
    return {
      files: data.map((file) => ({
        id: file.id,
        name: file.originalFilename ?? null,
        size: file.size ?? null,
      })),
    };
  }

  async remove(documentId: number): Promise<void> {
    await this.uspacy.call(deleteDocumentEndpoint(documentId), undefined);
  }

  async funnels(kind: 'deals' | 'leads') {
    const funnels = await this.uspacy.call(funnelsEndpoint(kind), undefined);
    return {
      funnels: funnels.map((funnel) => ({
        id: funnel.id,
        title: funnel.title,
        stages: funnel.stages.map((stage) => ({
          id: stage.id,
          title: stage.title,
        })),
      })),
    };
  }

  async requisites() {
    const { data } = await this.uspacy.call(requisitesEndpoint, undefined);
    return {
      requisites: data.map((item) => ({
        id: item.id,
        name: typeof item.name === 'string' ? item.name : null,
        is_basic: item.is_basic === true,
      })),
    };
  }

  async users() {
    const users = await this.uspacy.call(usersEndpoint, undefined);
    return {
      users: users.map((user) => ({
        id: user.id,
        first_name: typeof user.firstName === 'string' ? user.firstName : null,
        last_name: typeof user.lastName === 'string' ? user.lastName : null,
        active: user.active === true,
      })),
    };
  }
}
