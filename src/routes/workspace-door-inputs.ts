/** Transport keys only. The app's native strict schemas decide domain validity and current authority. */
import type { Request } from 'express';
export type WorkspaceBody = Record<string, unknown>;
export type WorkspaceJsonPath = '/workspaces/list' | '/workspaces/read' | '/workspaces/tasks/list'
  | '/workspaces/milestones/list' | '/workspaces/requests/list' | '/workspaces/documents/list'
  | '/workspaces/documents/versions/list' | '/workspaces/tasks/create' | '/workspaces/tasks/update'
  | '/workspaces/milestones/create' | '/workspaces/milestones/update' | '/workspaces/requests/create'
  | '/workspaces/requests/update' | '/workspaces/documents/review' | '/workspaces/goals/read' | '/workspaces/goals/update';
export const WORKSPACE_PREFIX = '/_members/workspaces';
export const WORKSPACE_FAMILY = /^\/_members\/workspaces(?:\/|$)/i;
export const WORKSPACE_FILE_BYTES = 50 * 1024 * 1024;
export const WORKSPACE_MULTIPART_BYTES = WORKSPACE_FILE_BYTES + 16 * 1024;

export function workspaceId(value: unknown): string | null {
  return typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value) ? value : null;
}
function record(value: unknown): WorkspaceBody | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as WorkspaceBody : null;
}
export function workspaceInput(value: unknown, keys: readonly string[]): WorkspaceBody | null {
  const body = record(value);
  return body && Object.keys(body).every(key => keys.includes(key)) ? body : null;
}
export function workspacePage(req: Request): WorkspaceBody | null {
  const query = workspaceInput(req.query, ['page', 'limit']);
  if (!query || Object.values(query).some(value => typeof value !== 'string' || !/^[1-9][0-9]{0,8}$/.test(value))) return null;
  return query;
}
export function workspaceSelectors(req: Request, child?: 'taskId' | 'milestoneId' | 'requestId' | 'documentId' | 'versionId'): WorkspaceBody | null {
  const engagementId = workspaceId(req.params.engagementId);
  if (!engagementId) return null;
  const value = child ? workspaceId(req.params[child]) : null;
  return child ? value ? { engagementId, [child]: value } : null : { engagementId };
}
export function workspaceGoal(body: unknown): WorkspaceBody | null {
  const outer = workspaceInput(body, ['goal']);
  if (!outer || !workspaceInput(outer.goal, ['expectedRevision', 'targetMinor', 'raisedMinor', 'currency', 'periodStart', 'periodEnd'])) return null;
  return outer;
}
