/** Exact private workspace routes; no target/action parameter and no caller-supplied actor/site authority. */
import express, { Router, type Request, type Response, type NextFunction, type ErrorRequestHandler } from 'express';
import { isSameSiteJsonPost, readMemberToken } from '../middleware/memberSession';
import { callApp, context, fail, isCompleteEnvelope, requireMemberCookie, unavailable } from './member-forwarding';
import { WORKSPACE_FAMILY, WORKSPACE_PREFIX as P, workspaceGoal, workspaceInput, workspacePage, workspaceSelectors,
  type WorkspaceBody, type WorkspaceJsonPath } from './workspace-door-inputs';
import { relayWorkspaceDownload, relayWorkspaceUpload } from './workspace-transfers';

export const workspaceDoorRouter = Router();
workspaceDoorRouter.use((req, res, next) => {
  if (WORKSPACE_FAMILY.test(req.path)) {
    res.set('Cache-Control', 'private, no-store').set('X-Robots-Tag', 'noindex, nofollow')
      .set('Referrer-Policy', 'no-referrer').set('X-Content-Type-Options', 'nosniff').vary('Cookie');
    // An early refusal must not leave the socket waiting for a body we deliberately never buffered.
    res.once('finish', () => { if (!req.complete) req.destroy(); });
  }
  next();
});
const json = express.json({ limit: '8kb', type: 'application/json' });
function sameSite(req: Request, res: Response, next: NextFunction): void {
  const emptyGet = req.method === 'GET' && !req.headers['transfer-encoding'] && Number(req.get('content-length') ?? 0) === 0;
  if (!isSameSiteJsonPost({ origin: req.get('origin'), host: req.get('host'), contentType: emptyGet ? req.get('content-type') ?? 'application/json' : req.get('content-type') })) {
    fail(res, 403, 'FORBIDDEN', 'This request is not allowed.'); return;
  }
  next();
}
type Input = (req: Request) => WorkspaceBody | null;
function add(method: 'get' | 'post', path: string, upstream: WorkspaceJsonPath, input: Input): void {
  workspaceDoorRouter[method](P + path, (req, _res, next) => req.method === method.toUpperCase() ? next() : next('route'),
    requireMemberCookie, sameSite, json, (req, res, next) => {
      const body = method === 'post' && Object.keys(req.query).length ? null : input(req), ctx = context(req, res);
      if (!ctx) return;
      if (!body) { fail(res, 400, 'INVALID_REQUEST', 'Check the client work details.'); return; }
      void callApp({ method: 'POST', path: upstream, ...ctx, token: readMemberToken(req.headers.cookie), body }).then(result => {
        if (!result || result.status >= 300 && result.status < 400 || !isCompleteEnvelope(result.envelope)) { unavailable(res); return; }
        if (result.retryAfter && /^[0-9]{1,6}$/.test(result.retryAfter)) res.set('Retry-After', result.retryAfter);
        res.status(result.status).json(result.envelope);
      }).catch(next);
    });
}
const page: Input = req => { const ids = workspaceSelectors(req), ask = workspacePage(req); return ids && ask ? { ...ask, ...ids } : null; };
const write = (keys: readonly string[], child?: Parameters<typeof workspaceSelectors>[1]): Input => req => {
  const ids = workspaceSelectors(req, child), body = workspaceInput(req.body, keys); return ids && body ? { ...body, ...ids } : null;
};
add('get', '', '/workspaces/list', workspacePage);
add('get', '/:engagementId', '/workspaces/read', req => Object.keys(req.query).length ? null : workspaceSelectors(req));
add('get', '/:engagementId/tasks', '/workspaces/tasks/list', page);
add('get', '/:engagementId/milestones', '/workspaces/milestones/list', page);
add('get', '/:engagementId/requests', '/workspaces/requests/list', page);
add('get', '/:engagementId/documents', '/workspaces/documents/list', page);
add('get', '/:engagementId/documents/:documentId/versions', '/workspaces/documents/versions/list', req => {
  const ids = workspaceSelectors(req, 'documentId'), ask = workspacePage(req); return ids && ask ? { ...ask, ...ids } : null;
});
const task = ['title', 'description', 'dueDate', 'milestoneId', 'owner', 'state'];
add('post', '/:engagementId/tasks', '/workspaces/tasks/create', write(task));
add('post', '/:engagementId/tasks/:taskId', '/workspaces/tasks/update', write([...task, 'expectedRevision'], 'taskId'));
add('post', '/:engagementId/milestones', '/workspaces/milestones/create', write(['title', 'dueDate', 'state']));
add('post', '/:engagementId/milestones/:milestoneId', '/workspaces/milestones/update', write(['title', 'dueDate', 'state', 'expectedRevision'], 'milestoneId'));
const request = ['title', 'instructions', 'dueDate', 'taskId', 'milestoneId'];
add('post', '/:engagementId/requests', '/workspaces/requests/create', write(request));
add('post', '/:engagementId/requests/:requestId', '/workspaces/requests/update', write([...request, 'state', 'expectedRevision'], 'requestId'));
add('post', '/:engagementId/versions/:versionId/review', '/workspaces/documents/review', req => {
  if (!['accepted', 'needs_revision'].includes(req.body?.state)) return null;
  return write(['expectedRevision', 'state'], 'versionId')(req);
});
add('get', '/:engagementId/goal', '/workspaces/goals/read', req => Object.keys(req.query).length ? null : workspaceSelectors(req));
add('post', '/:engagementId/goal', '/workspaces/goals/update', req => {
  const ids = workspaceSelectors(req), body = workspaceGoal(req.body); return ids && body ? { ...body, ...ids } : null;
});
// These consume streams before the shared legacy JSON middleware. Backend authorization precedes multipart buffering.
workspaceDoorRouter.post(P + '/:engagementId/documents', requireMemberCookie, relayWorkspaceUpload);
workspaceDoorRouter.post(P + '/:engagementId/documents/:documentId/versions', requireMemberCookie, relayWorkspaceUpload);
workspaceDoorRouter.post(P + '/:engagementId/versions/:versionId/download', requireMemberCookie, sameSite, json, relayWorkspaceDownload);
const errorHandler: ErrorRequestHandler = (error: unknown, req, res, next) => {
  if (!WORKSPACE_FAMILY.test(req.path)) { next(error); return; }
  const type = error instanceof Error ? (error as Error & { type?: string }).type : undefined;
  if (type === 'entity.too.large') { fail(res, 413, 'PAYLOAD_TOO_LARGE', 'This request is too large.'); return; }
  if (type === 'entity.parse.failed') { fail(res, 400, 'INVALID_REQUEST', 'Send valid JSON.'); return; }
  if (!res.headersSent) unavailable(res); else res.destroy();
};
workspaceDoorRouter.use(errorHandler);
workspaceDoorRouter.all(WORKSPACE_FAMILY, (_req, res) => fail(res, 404, 'NOT_FOUND', 'Client work could not be found.'));
