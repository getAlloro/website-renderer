/** Eight named same-origin billing calls; credentials stay between renderer and app. No database writes. */
import express, { Router, type ErrorRequestHandler, type Request, type Response } from 'express';
import { buildMemberCookie, isSameSiteJsonPost, isValidMemberToken, readMemberToken, safeNextPath } from '../middleware/memberSession';
import { buildMembershipEnrollmentCookie, clearMembershipEnrollmentCookie, readMembershipEnrollment } from '../middleware/membershipEnrollment';
import { callApp, context, fail, unavailable, type Envelope } from './member-forwarding';
import { MEMBERSHIP_ACTIONS, parseMembershipInput, type MembershipAction } from './membership-door-inputs';

const FAMILY = /^\/_members\/memberships(?:\/|$)/i;
const parse = express.json({ limit: '8kb', type: 'application/json' });
export const membershipDoorRouter = Router();

membershipDoorRouter.use((req, res, next) => {
  if (!FAMILY.test(req.path)) { next(); return; }
  res.set('Cache-Control', 'private, no-store').set('X-Robots-Tag', 'noindex, nofollow').vary('Cookie');
  if (req.method !== 'POST') { next(); return; }
  if (!isSameSiteJsonPost({ origin: req.get('origin'), host: req.headers.host, contentType: req.get('content-type') })) {
    fail(res, 403, 'FORBIDDEN', 'This request is not allowed.'); return;
  }
  parse(req, res, next);
});

function complete(envelope: Envelope): boolean {
  return envelope.success ? envelope.error === null && envelope.data !== undefined
    : envelope.data === null && !!envelope.error && typeof envelope.error.code === 'string' && typeof envelope.error.message === 'string';
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function setVerifiedProof(req: Request, res: Response, data: unknown): boolean {
  const value = record(data);
  if (!value || value.intentId !== req.body.intentId || value.purpose !== req.body.purpose) return false;
  const cookie = buildMembershipEnrollmentCookie(value.token, value.expiresAt, req.headers.host);
  if (!cookie) return false;
  res.append('Set-Cookie', cookie);
  res.status(200).json({ success: true, data: { verified: true, intentId: value.intentId, purpose: value.purpose }, error: null });
  return true;
}

function setClaimedSession(req: Request, res: Response, data: unknown): boolean {
  const value = record(data);
  if (!value || !isValidMemberToken(value.token)) return false;
  res.append('Set-Cookie', buildMemberCookie(value.token, req.headers.host));
  res.append('Set-Cookie', clearMembershipEnrollmentCookie(req.headers.host));
  res.status(200).json({ success: true, data: { signedIn: true, next: safeNextPath(value.next) }, error: null });
  return true;
}

async function forward(req: Request, res: Response, action: MembershipAction): Promise<void> {
  const body = parseMembershipInput(action, req.body);
  if (!body) { fail(res, 400, 'INVALID_REQUEST', 'This membership request is not valid.'); return; }
  const ctx = context(req, res);
  if (!ctx) return;
  const token = readMemberToken(req.headers.cookie), enrollmentToken = readMembershipEnrollment(req.headers.cookie);
  const publicAction = action === 'plans' || action === 'enroll/code' || action === 'enroll/verify';
  if (!publicAction && (!token && !enrollmentToken || action === 'claim' && !enrollmentToken)) {
    fail(res, 401, 'SITE_MEMBERS_UNAUTHENTICATED', 'Verify your email or sign in to continue.'); return;
  }
  const result = await callApp({ method: 'POST', path: `/memberships/${action}`, ...ctx, body,
    token, enrollmentToken });
  if (!result || !complete(result.envelope)) { unavailable(res); return; }
  if (result.retryAfter && /^[0-9]{1,6}$/.test(result.retryAfter)) res.set('Retry-After', result.retryAfter);
  const { envelope } = result;
  if (!envelope.success) {
    res.status(result.status >= 400 ? result.status : 502).json({ success: false, data: null,
      error: envelope.error ? { code: envelope.error.code, message: envelope.error.message } : null }); return;
  }
  if (result.status !== 200) { unavailable(res); return; }
  if (action === 'enroll/verify') { if (!setVerifiedProof(req, res, envelope.data)) unavailable(res); return; }
  if (action === 'claim') { if (!setClaimedSession(req, res, envelope.data)) unavailable(res); return; }
  res.status(200).json({ success: true, data: envelope.data, error: null });
}

for (const action of MEMBERSHIP_ACTIONS) membershipDoorRouter.post(`/_members/memberships/${action}`, (req, res, next) => {
  void forward(req, res, action).catch(next);
});

const bodyFailure: ErrorRequestHandler = (error: unknown, req, res, next) => {
  if (!FAMILY.test(req.path)) { next(error); return; }
  const type = error instanceof Error ? (error as Error & { type?: string }).type : undefined;
  if (type === 'entity.too.large') { fail(res, 413, 'PAYLOAD_TOO_LARGE', 'This request is too large.'); return; }
  if (type === 'entity.parse.failed') { fail(res, 400, 'INVALID_REQUEST', 'Send a valid JSON request.'); return; }
  next(error);
};
membershipDoorRouter.use(bodyFailure);
membershipDoorRouter.all(FAMILY, (_req, res) => { fail(res, 404, 'NOT_FOUND', 'This membership request was not found.'); });
