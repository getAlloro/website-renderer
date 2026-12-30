/** Fixed app transport shared by existing member routes and the eight private event/booking routes. */
import type { Request, Response, NextFunction } from 'express';
import { getApiBaseUrl } from '../lib/apiBaseUrl';
import { hostWithoutPort, readMemberToken, resolveVisitorIp } from '../middleware/memberSession';
import type { MemberDoorBody } from './member-door-inputs';
import type { MembershipDoorBody, MembershipDoorPath } from './membership-door-inputs';
import type { WorkspaceBody, WorkspaceJsonPath } from './workspace-door-inputs';
import type { ProfileJsonPath } from './profile-door-inputs';

const APP_PATH = '/api/site-members-public';
const UPSTREAM_TIMEOUT_MS = 10_000;
const HOST_SHAPE = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/;
export type MemberDoorPath = '/events/read' | '/events/reserve' | '/events/checkout' | '/events/waitlist'
  | '/events/list' | '/bookings/config' | '/bookings/slots' | '/bookings/requests' | '/bookings/intake-link';

// Must match the header and env names in the app's config/siteMembers.ts.
const SECRET_ENV = 'SITE_MEMBERS_RENDERER_SECRET';
const SECRET_HEADER = 'x-alloro-renderer-secret';
const SITE_HOST_HEADER = 'x-alloro-site-host';
const VISITOR_IP_HEADER = 'x-alloro-visitor-ip';
// The visitor's browser name, sent only on an agreement signature so the signed copy records her browser.
const VISITOR_AGENT_HEADER = 'x-alloro-visitor-agent';
const VISITOR_AGENT_MAX_LENGTH = 512;
const MEMBER_TOKEN_HEADER = 'x-alloro-member-token';

export interface Envelope {
  success: boolean;
  data: unknown;
  error: { code: string; message: string } | null;
}

export function fail(res: Response, status: number, code: string, message: string): void {
  // Advertise closure before rejecting a body we have deliberately not finished reading.
  if (res.req && !res.req.complete) res.set('Connection', 'close');
  res.status(status).json({ success: false, data: null, error: { code, message } } satisfies Envelope);
}

export function unavailable(res: Response): void {
  fail(res, 503, 'MEMBERS_UNAVAILABLE', 'Sign-in is not available right now. Please try again.');
}

function isEnvelope(value: unknown): value is Envelope {
  return !!value && typeof value === 'object' && typeof (value as { success?: unknown }).success === 'boolean';
}

export function signerBrowser(req: Request): string | null {
  return req.get('user-agent')?.slice(0, VISITOR_AGENT_MAX_LENGTH) || null;
}

export function boundedString(value: unknown, maxLength: number): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength ? value : null;
}

/** The site host this request was served on, without a port. Null when it is not a plain hostname. */
export function siteHost(req: Request): string | null {
  const host = hostWithoutPort(req.headers.host);
  return HOST_SHAPE.test(host) ? host : null;
}

export interface UpstreamCall {
  method: 'GET' | 'POST';
  path:
    | '/code' | '/verify' | '/session' | '/signout' | '/files/open'
    | '/courses/list' | '/courses/outline' | '/lessons/state' | '/lessons/done' | '/lessons/undo'
    | '/home' | '/builder' | '/dashboard' | '/search' | '/updates' | '/updates/read' | '/lessons/open'
    | '/app-review/session' | '/app-review/dashboard' | '/app-review/builder'
    | '/community/boards' | '/community/board' | '/community/topic' | '/community/profile'
    | '/community/topics/create' | '/community/replies/create' | '/community/posts/edit' | '/community/posts/delete'
    | '/community/posts/report' | '/camp/feed' | '/camp/reaction'
    | '/guardian/gate' | '/guardian/application' | '/guardian/inquiry'
    | '/forms/submit'
    | '/agreements' | '/agreements/open' | '/agreements/sign'
    | MemberDoorPath | MembershipDoorPath | WorkspaceJsonPath | ProfileJsonPath;
  host: string;
  visitorIp: string | null;
  visitorAgent?: string | null;
  /** Actual browser Origin, only after the fixed member intake route validates it. */
  origin?: string;
  token?: string | null;
  /** Read only from the renderer's own enrollment cookie; never a browser-provided header. */
  enrollmentToken?: string | null;
  // Legacy payloads retain their types; new door inputs are separately whitelisted and typed.
  body?: Record<string, string | boolean | number | Record<string, unknown>> | MemberDoorBody | MembershipDoorBody | WorkspaceBody;
}

/**
 * One call to the app. Null means "not available": no secret configured, a network
 * failure, a timeout, or an answer that is not the agreed envelope.
 */
export async function callApp(call: UpstreamCall): Promise<{ status: number; envelope: Envelope; retryAfter: string | null } | null> {
  const secret = process.env[SECRET_ENV];
  if (!secret) return null;

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json',
    [SECRET_HEADER]: secret,
    [SITE_HOST_HEADER]: call.host,
  };
  if (call.visitorIp) headers[VISITOR_IP_HEADER] = call.visitorIp;
  if (call.visitorAgent) headers[VISITOR_AGENT_HEADER] = call.visitorAgent;
  if (call.token) headers[MEMBER_TOKEN_HEADER] = call.token;
  if (call.enrollmentToken) headers['x-alloro-membership-enrollment-token'] = call.enrollmentToken;
  if (call.origin) headers.origin = call.origin;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const upstream = await fetch(`${getApiBaseUrl()}${APP_PATH}${call.path}`, {
      method: call.method,
      headers,
      body: call.method === 'POST' ? JSON.stringify(call.body ?? {}) : undefined,
      redirect: 'manual',
      signal: controller.signal,
    });
    const envelope: unknown = await upstream.json();
    if (!isEnvelope(envelope)) {
      console.warn(`[members] ${call.path} answered ${upstream.status} without the expected envelope`);
      return null;
    }
    return { status: upstream.status, envelope, retryAfter: upstream.headers.get('retry-after') };
  } catch (err) {
    // The error name only (AbortError, TypeError, SyntaxError): a message could carry request detail.
    console.warn(`[members] ${call.path} failed: ${err instanceof Error ? err.name : 'unknown error'}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function context(req: Request, res: Response): { host: string; visitorIp: string | null } | null {
  const host = siteHost(req);
  if (!host) {
    fail(res, 400, 'INVALID_REQUEST', 'This request is not valid.');
    return null;
  }
  return { host, visitorIp: resolveVisitorIp(req.socket.remoteAddress, req.headers['x-forwarded-for']) };
}

/** Only the eight new private paths use this fast local refusal; legacy routes keep upstream policy. */
function readMemberTokenOrRefuse(req: Request, res: Response): string | null {
  const token = readMemberToken(req.headers.cookie);
  if (!token) fail(res, 401, 'SITE_MEMBERS_UNAUTHENTICATED', 'Please sign in to continue.');
  return token;
}
export function requireMemberCookie(req: Request, res: Response, next: NextFunction): void {
  if (readMemberTokenOrRefuse(req, res)) next();
}

/** The new paths require the complete protocol; existing callApp consumers retain their legacy check. */
export function isCompleteEnvelope(value: Envelope): boolean {
  if (!Object.prototype.hasOwnProperty.call(value, 'data')) return false;
  if (value.success) return value.error === null;
  return value.data === null && value.error !== null && typeof value.error === 'object'
    && typeof value.error.code === 'string' && typeof value.error.message === 'string';
}
export async function forwardMemberCall(req: Request, res: Response, path: MemberDoorPath, body: MemberDoorBody): Promise<void> {
  const token = readMemberTokenOrRefuse(req, res);
  if (!token) return;
  const ctx = context(req, res);
  if (!ctx) return;
  const origin = path === '/bookings/intake-link' && typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
  const visitorAgent = path === '/events/reserve' && 'signature' in body && body.signature ? signerBrowser(req) : null;
  const result = await callApp({ method: 'POST', path, ...ctx, token, body, visitorAgent, ...(origin ? { origin } : {}) });
  if (!result || !isCompleteEnvelope(result.envelope)) { unavailable(res); return; }
  if (result.retryAfter && /^[0-9]{1,6}$/.test(result.retryAfter)) res.set('Retry-After', result.retryAfter);
  res.status(result.status).json(result.envelope);
}
