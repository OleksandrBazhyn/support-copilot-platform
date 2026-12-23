import { z } from 'zod';
import { defineEndpoint } from './endpoint.js';

// Documents (invoices, acts) that Uspacy builds from a template for a deal.
// Shapes are from the web UI HAR of 23.12.2026. Only the metadata of a
// document's files is read: their links are signed and stay inside Uspacy.

const READ_TIMEOUT_MS = 15_000;
const WRITE_TIMEOUT_MS = 60_000;

const documentRecord = z.looseObject({
  id: z.number().int(),
  name: z.string().nullish(),
  number: z.number().nullish(),
});

export const documentTemplatesEndpoint = (
  dealsTableId: number,
  funnelId: number,
) => {
  const query = new URLSearchParams({ 'is_active[]': '1', list: '50' });
  query.set('binding_entities[0][entity_id]', String(Math.trunc(dealsTableId)));
  query.set('binding_entities[0][funnels][0]', String(Math.trunc(funnelId)));
  return defineEndpoint({
    name: 'document_templates',
    method: 'GET',
    path: `/crm/v1/documents/templates?${query}`,
    body: z.undefined(),
    response: z.looseObject({
      data: z.array(z.looseObject({ id: z.number().int(), name: z.string() })),
    }),
    timeoutMs: READ_TIMEOUT_MS,
  });
};

export const createDocumentEndpoint = defineEndpoint({
  name: 'create_document',
  method: 'POST',
  path: '/crm/v1/documents',
  body: z.object({
    entity_type: z.literal('deals'),
    entity_id: z.number().int(),
    template_id: z.number().int(),
  }),
  response: documentRecord,
  timeoutMs: WRITE_TIMEOUT_MS,
});

export const deleteDocumentEndpoint = (documentId: number) =>
  defineEndpoint({
    name: 'delete_document',
    method: 'DELETE',
    path: `/crm/v1/documents/${Math.trunc(documentId)}`,
    body: z.undefined(),
    // 204 with no body is what the UI got; any other body is not an error
    response: z.unknown().transform(() => undefined),
    timeoutMs: WRITE_TIMEOUT_MS,
  });

export const documentFilesEndpoint = (documentId: number) =>
  defineEndpoint({
    name: 'document_files',
    method: 'GET',
    path: `/files/v1/files?${new URLSearchParams({
      entityType: 'documents',
      entityId: String(Math.trunc(documentId)),
    })}`,
    body: z.undefined(),
    response: z.looseObject({
      data: z.array(
        z.looseObject({
          id: z.number().int(),
          originalFilename: z.string().nullish(),
          size: z.number().nullish(),
        }),
      ),
    }),
    timeoutMs: READ_TIMEOUT_MS,
  });
