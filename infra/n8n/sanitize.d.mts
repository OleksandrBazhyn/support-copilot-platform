export interface Node {
  id?: string;
  name: string;
  type: string;
  parameters: Record<string, unknown>;
  position?: number[];
  credentials?: Record<string, { id?: string; name?: string }>;
  webhookId?: string;
  [key: string]: unknown;
}

export interface Workflow {
  id?: string;
  name: string;
  active?: boolean;
  nodes: Node[];
  connections: Record<string, unknown>;
  pinData?: Record<string, unknown>;
  settings?: Record<string, unknown>;
  meta?: Record<string, unknown>;
  tags?: unknown[];
  [key: string]: unknown;
}

/** placeholder → the real value (infra/n8n/local.json) */
export type Locals = Record<string, string>;

export interface Leak {
  path: string;
  reason: string;
}

export function sheetIdOf(text: string): string | null;
export function sanitizeWorkflow(workflow: Workflow, locals: Locals): Workflow;
export function restoreWorkflow(
  workflow: Workflow,
  locals: Locals,
): { workflow: Workflow; missing: string[] };
export function findLeaks(workflow: Workflow): Leak[];
export function sameWorkflow(a: Workflow, b: Workflow): boolean;
export function slug(title: string): string;
