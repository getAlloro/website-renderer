/** Private website review. The app authorizes the website member again on every read and save. */
import type { Request, Response } from 'express';
import { readMemberToken, resolveVisitorIp } from '../middleware/memberSession';
import { callApp, fail, isCompleteEnvelope, siteHost, unavailable, type UpstreamCall } from './member-forwarding';
import { appRelease, LEGACY_REVIEW, type AppPackage } from '../services/organization-app-releases';

export const REVIEW_API = /^\/_members\/app-review(?:\/|$)/i;

type ReviewCall = Pick<UpstreamCall, 'method' | 'body'> & {
  path: '/app-review/session' | '/app-review/dashboard' | '/app-review/builder';
};

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** The interview is the only writable part of review. Never relay participant or project selectors. */
function interviewBody(value: unknown): ReviewCall['body'] | null {
  if (!object(value)) return null;
  const { action, revision, payload } = value;
  if (action === 'open' || action === 'interview') return Object.keys(value).length === 1 ? { action } : null;
  if (action !== 'saveAnswer' || Object.keys(value).length !== 3 ||
      typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0 ||
      !object(payload) || Object.keys(payload).length !== 2) return null;
  const { questionId, text } = payload;
  if (typeof questionId !== 'string' || !/^(?:[1-9]|1\d|2[0-8])$/.test(questionId) ||
      typeof text !== 'string' || !text.trim() || text.length > 4000) return null;
  return { action, revision, payload: { questionId, text } };
}

/** The original signed review response omitted the pin and only supported the original package. */
function reviewPackage(value: unknown): AppPackage | undefined {
  if (value === undefined) return LEGACY_REVIEW;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const descriptor = value as Record<string, unknown>;
  const pkg = appRelease(descriptor.key, descriptor.version);
  if (pkg?.release.kind === 'base-camp' && descriptor.kind === pkg.release.kind
    && descriptor.packageRef === pkg.release.packageRef) return pkg;
}

async function reviewCall(req: Request, token: string, call: ReviewCall) {
  const host = siteHost(req);
  if (!host) return null;
  const visitorIp = resolveVisitorIp(req.socket.remoteAddress, req.headers['x-forwarded-for']);
  const result = await callApp({ host, visitorIp, token, ...call });
  if (!result || !isCompleteEnvelope(result.envelope)) return null;
  if (!result.envelope.success) return result.status >= 400 ? result : null;
  if (result.status !== 200) return null;
  if (call.path === '/app-review/session') {
    const data = result.envelope.data;
    if (!object(data) || data.signedIn !== true || data.appReview !== true) return null;
    const pkg = reviewPackage(data.release);
    return pkg ? { ...result, pkg } : null;
  }
  return result;
}

export async function reviewSession(req: Request): Promise<{ status: number; pkg?: AppPackage }> {
  const token = readMemberToken(req.headers.cookie);
  if (!token) return { status: 401 };
  const result = await reviewCall(req, token, { method: 'GET', path: '/app-review/session' });
  return result && 'pkg' in result ? { status: result.status, pkg: result.pkg } : { status: result?.status ?? 503 };
}

/** Mounted after the members router's private headers, same-site JSON check and bounded parser. */
export async function appReviewApi(req: Request, res: Response): Promise<void> {
  res.set('Referrer-Policy', 'no-referrer');
  const token = readMemberToken(req.headers.cookie);
  if (!token) return fail(res, 401, 'SITE_MEMBERS_UNAUTHENTICATED', 'Please sign in to continue.');
  let call: ReviewCall;
  if (req.method === 'GET' && req.originalUrl === '/_members/app-review/session') {
    call = { method: 'GET', path: '/app-review/session' };
  } else if (req.method === 'POST' && req.originalUrl === '/_members/app-review/dashboard') {
    if (!object(req.body) || Object.keys(req.body).length) return fail(res, 400, 'INVALID_INPUT', 'Check the submitted fields.');
    call = { method: 'POST', path: '/app-review/dashboard', body: {} };
  } else if (req.method === 'POST' && req.originalUrl === '/_members/app-review/builder') {
    const body = interviewBody(req.body);
    if (!body) return fail(res, 400, 'INVALID_INPUT', 'Check the submitted fields.');
    call = { method: 'POST', path: '/app-review/builder', body };
  } else {
    return fail(res, 404, 'NOT_FOUND', 'Not found.');
  }
  const result = await reviewCall(req, token, call);
  if (!result) return unavailable(res);
  res.status(result.status).json(result.envelope);
}
