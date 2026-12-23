export { UspacyClient, type UspacyClientOptions } from './client.js';
export { defineEndpoint, type Endpoint } from './endpoint.js';
export {
  UspacyAuthError,
  UspacyContractError,
  UspacyUnavailableError,
} from './errors.js';
export {
  MemoryTokenStore,
  type StoredToken,
  type TokenStore,
} from './token-store.js';
export {
  companyCardEndpoint,
  contactCompaniesEndpoint,
  COMPANIES_PAGE_SIZE,
  EDRPOU_FIELD,
  leadCompanyEndpoint,
  searchByPhoneEndpoint,
} from './companies.js';
export { transcribeEndpoint, TRANSCRIBE_TIMEOUT_MS } from './transcribe.js';
export type { UspacyHealth } from './health.js';
export { createdDealsCountEndpoint } from './deals.js';
export {
  companiesByEdrpouEndpoint,
  companyDealsEndpoint,
  contactLeadsEndpoint,
  contactsByEmailEndpoint,
  contactsByPhoneEndpoint,
  createEntityEndpoint,
  deleteEntityEndpoint,
  ENTITY_KINDS,
  entityTablesEndpoint,
  funnelsEndpoint,
  getEntityEndpoint,
  requisitesEndpoint,
  updateEntityEndpoint,
  usersEndpoint,
  type EntityKind,
} from './crm.js';
export {
  createNoteEndpoint,
  deleteNoteEndpoint,
  listNotesEndpoint,
  noNotes,
  noteBodyFor,
  updateNoteEndpoint,
  type NoteTarget,
} from './notes.js';
export {
  addListProductEndpoint,
  dealProductListEndpoint,
  productEndpoint,
  productsEndpoint,
  updateProductListEndpoint,
  type ListProduct,
} from './products.js';
export {
  createDocumentEndpoint,
  deleteDocumentEndpoint,
  documentFilesEndpoint,
  documentTemplatesEndpoint,
} from './documents.js';
