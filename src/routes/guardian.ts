/** Only public inquiry endpoints have a browser address. The content decision is renderer-to-app only. */
import type { Request, Response } from 'express';
import { randomBytes } from 'node:crypto';
import { getApiBaseUrl } from '../lib/apiBaseUrl';
import { SECURITY_HEADERS } from '../middleware/securityHeaders';
import { readMemberToken, resolveVisitorIp } from '../middleware/memberSession';
import { boundedString, callApp, context, fail, isCompleteEnvelope, siteHost, unavailable } from './member-forwarding';

const INDEX = new Map<string, string>([
  ['/member-home', 'home'], ['/member-events', 'events'], ['/member-courses', 'courses'], ['/member-forms', 'forms'],
]);
export type GuardianKind = 'home' | 'events' | 'courses' | 'forms' | 'lesson' | 'detail' | 'form';

/** Called only after a live native guard has granted the request to a restricted account. */
export async function guardianKind(req: Request): Promise<GuardianKind | null> {
  const host = siteHost(req);
  const token = readMemberToken(req.headers.cookie);
  const path = req.path;
  if (!host || !token || path.length > 2048) return null;
  const result = await callApp({
    method: 'POST', path: '/guardian/gate', host, token, body: { path },
    visitorIp: resolveVisitorIp(req.socket.remoteAddress, req.headers['x-forwarded-for']),
  });
  if (!result || result.status !== 200 || !result.envelope.success || !isCompleteEnvelope(result.envelope)) return null;
  const data = result.envelope.data as { allowed?: unknown; kind?: unknown } | null;
  if (data?.allowed !== true) return null;
  const kind = data.kind;
  if (typeof kind !== 'string') return null;
  if (INDEX.get(path) === kind) return kind as GuardianKind;
  if (kind === 'lesson' && /^\/[a-z0-9-]+\/[a-z0-9-]+$/.test(path)) return kind;
  if (kind === 'form' && /^\/forms\/[a-z0-9-]+$/.test(path)) return kind;
  if (kind === 'detail' && /^\/events\/[a-z0-9-]+$/.test(path)) return kind;
  return null;
}

function inquiryBody(value: unknown) {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 4) return null;
  const fields = value as Record<string, unknown>;
  const parentName = boundedString(fields.parentName, 120), parentEmail = boundedString(fields.parentEmail, 254);
  const ageRange = fields.ageRange;
  if (!parentName || !parentEmail || fields.guardian !== true ||
    (ageRange !== '12-13' && ageRange !== '14-15' && ageRange !== '16-17')) return null;
  return { parentName, parentEmail, ageRange, guardian: true };
}

/** The site's opt-in, rate limit, validation and staff routing are owned by the app. Never forward cookies. */
export async function guardianApplication(req: Request, res: Response): Promise<void> {
  const ctx = context(req, res);
  if (!ctx) return;
  const body = req.method === 'POST' ? inquiryBody(req.body) : undefined;
  if (body === null || req.originalUrl.includes('?')) {
    fail(res, 400, 'INVALID_REQUEST', 'Check the guardian application details.'); return;
  }
  const result = await callApp(body
    ? { method: 'POST', path: '/guardian/inquiry', ...ctx, body }
    : { method: 'GET', path: '/guardian/application', ...ctx });
  if (!result || result.status >= 300 && result.status < 400 || !isCompleteEnvelope(result.envelope)) {
    unavailable(res); return;
  }
  if (result.retryAfter && /^[0-9]{1,6}$/.test(result.retryAfter)) res.set('Retry-After', result.retryAfter);
  res.status(result.status).json(result.envelope);
}

export interface GuardianRender {
  kind: GuardianKind | 'application';
  formNonce?: string;
}

/** Restrict executable content to the app's managed scripts and, on assigned forms only, the native form handler. */
export function protectGuardianRender(res: Response, kind: GuardianRender['kind']): GuardianRender {
  const formNonce = kind === 'form' ? randomBytes(20).toString('base64') : undefined;
  const origin = new URL(getApiBaseUrl()).origin;
  const scripts = [origin + '/api/imports/', ...(formNonce ? ["'nonce-" + formNonce + "'"] : [])];
  const policy = [
    SECURITY_HEADERS['Content-Security-Policy'], 'script-src ' + scripts.join(' '),
    "connect-src 'self'", "frame-src 'none'", "form-action 'self'",
  ];
  res.set('Content-Security-Policy', policy.join('; ')).set('Referrer-Policy', 'no-referrer');
  return { kind, formNonce };
}
