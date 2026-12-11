/** Fixed own-profile and public preference operations, mounted before legacy Members middleware. */
import express, { Router, type Request, type Response, type NextFunction, type ErrorRequestHandler } from 'express';
import { isSameSiteJsonPost, readMemberToken } from '../middleware/memberSession';
import { callApp, context, fail, isCompleteEnvelope, requireMemberCookie, unavailable } from './member-forwarding';
import { PROFILE_FAMILY, PROFILE_PREFIX as P, profileBody, profileId, profileSave, type ProfileBody, type ProfileJsonPath } from './profile-door-inputs';
import { relayProfilePhoto, relayProfileUpload } from './profile-transfers';
export const profileDoorRouter = Router();
profileDoorRouter.use((req, res, next) => {
  if (PROFILE_FAMILY.test(req.path)) {
    res.set('Cache-Control', 'private, no-store').set('X-Robots-Tag', 'noindex, nofollow').set('Referrer-Policy', 'no-referrer')
      .set('X-Content-Type-Options', 'nosniff').vary('Cookie');
    res.once('finish', () => { if (!req.complete) req.destroy(); });
  }
  next();
});
const json = express.json({ limit: '8kb', type: 'application/json' });
function sameSite(req: Request, res: Response, next: NextFunction): void {
  const read = req.method === 'GET';
  if (read && (req.headers['transfer-encoding'] || Number(req.get('content-length') ?? 0) !== 0)) { fail(res, 400, 'INVALID_REQUEST', 'A read takes no body.'); return; }
  if (!isSameSiteJsonPost({ origin: req.get('origin'), host: req.get('host'), contentType: read ? 'application/json' : req.get('content-type') })) {
    fail(res, 403, 'FORBIDDEN', 'This request is not allowed.'); return;
  }
  next();
}
function add(method: 'get' | 'post' | 'delete', path: string, upstream: ProfileJsonPath, input: (req: Request) => ProfileBody | null, needsMember = true): void {
  profileDoorRouter[method](path, (req, _res, next) => req.method === method.toUpperCase() ? next() : next('route'),
    (req, res, next) => needsMember ? requireMemberCookie(req, res, next) : next(), sameSite, json, (req, res, next) => {
      const body = Object.keys(req.query).length ? null : input(req), ctx = context(req, res); if (!ctx) return;
      if (!body) { fail(res, 400, 'INVALID_REQUEST', 'Check the profile details.'); return; }
      void callApp({ method: 'POST', path: upstream, ...ctx, token: readMemberToken(req.headers.cookie), body }).then(result => {
        if (!result || result.status >= 300 && result.status < 400 || !isCompleteEnvelope(result.envelope)) { unavailable(res); return; }
        if (result.retryAfter && /^[0-9]{1,6}$/.test(result.retryAfter)) res.set('Retry-After', result.retryAfter);
        res.status(result.status).json(result.envelope);
      }).catch(next);
    });
}
add('get', P, '/consultant-profile/own/read', () => ({}));
add('post', P, '/consultant-profile/own/save', req => profileSave(req.body));
add('delete', P + '/photo', '/consultant-profile/own/photo-remove', req => profileBody(req.body, ['expectedProfileRevision']));
add('post', '/_members/consultants/hint', '/consultants/hint', req => {
  const body = profileBody(req.body, ['postId']); return body && profileId(body.postId) ? body : null;
}, false);
profileDoorRouter.post(P + '/photo', requireMemberCookie, relayProfileUpload);
profileDoorRouter.get(P + '/photo', (req, _res, next) => req.method === 'GET' ? next() : next('route'), requireMemberCookie, sameSite, relayProfilePhoto);
profileDoorRouter.get('/_members/consultants/:postId/photo', (req, _res, next) => req.method === 'GET' ? next() : next('route'), sameSite, relayProfilePhoto);
const errors: ErrorRequestHandler = (error: unknown, req, res, next) => {
  if (!PROFILE_FAMILY.test(req.path)) { next(error); return; }
  const type = error instanceof Error ? (error as Error & { type?: string }).type : undefined;
  if (type === 'entity.too.large') { fail(res, 413, 'PAYLOAD_TOO_LARGE', 'This request is too large.'); return; }
  if (type === 'entity.parse.failed') { fail(res, 400, 'INVALID_REQUEST', 'Send valid JSON.'); return; }
  if (!res.headersSent) unavailable(res); else res.destroy();
};
profileDoorRouter.use(errors);
profileDoorRouter.all(PROFILE_FAMILY, (_req, res) => fail(res, 404, 'NOT_FOUND', 'Consultant profile could not be found.'));
