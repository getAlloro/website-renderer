/**
 * Site member sign-in routes
 *
 * Same-origin routes on the site's own domain. The browser talks only to this
 * renderer; the renderer forwards to the Alloro app with a shared secret, the site
 * host and the visitor address, then sets or clears the host-only session cookie.
 * The session token never reaches page script: /verify removes it from the answer.
 *
 * Mounted AFTER the subdomain middleware (the site host must be known) and BEFORE
 * the catch-all site route. JSON bodies are parsed here and nowhere else, capped at
 * 8 KiB. Nothing here reads or writes the database.
 *
 * GET /_members/files/:id is the stable address of a library file. The app decides who
 * may open it; an allowed member is redirected to a signed link that lasts five minutes.
 * That link appears in the Location header of that redirect and nowhere else.
 *
 * Courses (getAlloro/alloro plans/11192026-site-courses-library, T6), all private and no-store:
 *   GET    /_members/courses                 the member's courses
 *   GET    /_members/courses/:slug           one course's lessons, open or locked, done or not
 *   GET    /_members/lessons/:postId         one post's done mark and attached files
 *   POST   /_members/lessons/:postId/done    mark it done      DELETE  the same address: undo
 * The app decides everything (switch, session, groups, which website owns the post); these
 * routes check the shape of the address, forward the session cookie's token, and pass the
 * answer through.
 *
 * Member home (getAlloro/alloro plans/12022026-members-community, T7), private and no-store:
 *   GET    /_members/home                    what this member sees on /member-home
 * The app answers 404 while the site's Community switch is off and 401 without a live session.
 *
 * Boards, topics and replies (getAlloro/alloro plans/12032026-members-community-boards, T7), private, no-store
 * and kept out of search:
 *   GET    /_members/community                       the boards this member may open
 *   GET    /_members/community/boards/:boardId       one board's topics (?page=)
 *   GET    /_members/community/topics/:topicId       one topic's posts (?page=)
 *   POST   /_members/community/profile               the name she posts under
 *   POST   /_members/community/boards/:boardId/topics    start a topic
 *   POST   /_members/community/topics/:topicId/replies   reply
 *   POST   /_members/community/posts/:postId         change her own post     DELETE  the same address: delete it
 *   POST   /_members/community/posts/:postId/report  report another member's post, with one fixed reason
 *                                                    (getAlloro/alloro plans/12032026-members-community-safety, T7)
 * The app decides everything (the Boards switch, the session, her groups, which website owns the board, the
 * edit window, every limit). These routes check the shape of the address and of each field, forward the
 * session cookie's token and ONLY the named text fields, and pass the answer through. Who is asking is never
 * read from the request. The three routes that carry a post take a JSON body up to 24 KiB; every other
 * route keeps 8 KiB.
 *
 * Members-only forms (getAlloro/alloro plans/12082026-member-form-group-gate, B6), private and no-store:
 *   POST   /_members/forms/submit                one answer to a form set to members or chosen groups
 *   POST   /_members/agreements                  her agreements: Waiting, then Signed (contracts & agreements S2)
 *   POST   /_members/agreements/open             one of her agreements, the frozen document
 *   POST   /_members/agreements/sign             sign one: consent, typed name, the document hash
 * The agreement routes forward only the named fields with the session cookie's token. Who she is and
 * which agreements are hers are the app's decision. Each answer is private to her and never cached.
 * The form script sends a marked form here (form.service.ts stamps the marker). The app decides who may
 * send it (the session, her groups, which website owns the form); this route checks the shape of each
 * field, forwards ONLY the named fields with the session cookie's token and the visitor address, and
 * passes the answer through. Its body cap is the app's, 256 KiB, because a form answer can be long.
 *
 * Never log an email, a code, a token or a cookie from this file.
 */

import express, { Router, Request, Response, NextFunction } from 'express';
import { getApiBaseUrl } from '../lib/apiBaseUrl';
import { memberForbiddenPage } from '../templates/member-forbidden';
import { pageNotFoundPage } from '../templates/page-not-found';
import {
  buildClearMemberCookie,
  buildMemberCookie,
  buildSignInRedirect,
  hostWithoutPort,
  isSameSiteJsonPost,
  isValidMemberToken,
  readMemberToken,
  resolveVisitorIp,
  safeNextPath,
} from '../middleware/memberSession';

const APP_PATH = '/api/site-members-public';
const UPSTREAM_TIMEOUT_MS = 10_000;
const BODY_LIMIT = '8kb';
// A member's post is up to 4,000 characters, which does not fit in 8 KiB once encoded.
// Must match SITE_COMMUNITY_WRITE_BODY_LIMIT in the app's config/siteCommunity.ts.
const COMMUNITY_WRITE_BODY_LIMIT = '24kb';
// A members-only form's answer. Must match FORM_MEMBER_SEND_BODY_LIMIT in the app's config/formSendAccess.ts.
const FORM_SEND_BODY_LIMIT = '256kb';

// Must match the header and env names in the app's config/siteMembers.ts.
const SECRET_ENV = 'SITE_MEMBERS_RENDERER_SECRET';
const SECRET_HEADER = 'x-alloro-renderer-secret';
const SITE_HOST_HEADER = 'x-alloro-site-host';
const VISITOR_IP_HEADER = 'x-alloro-visitor-ip';
// The visitor's browser name, sent only on an agreement signature so the signed copy records her browser.
const VISITOR_AGENT_HEADER = 'x-alloro-visitor-agent';
const VISITOR_AGENT_MAX_LENGTH = 512;
const MEMBER_TOKEN_HEADER = 'x-alloro-member-token';

const MAX_EMAIL_LENGTH = 320;
const MAX_CODE_LENGTH = 64;
const MAX_NEXT_LENGTH = 512;
const HOST_SHAPE = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/;

const FILES_PATH = '/_members/files/';
const FILE_ID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SIGNED_LINK_SHAPE = /^https:\/\/[^\s]+$/;
// Must match the codes in the app's SiteMembersPublicError.ts.
const FILE_FORBIDDEN_CODE = 'SITE_MEMBERS_FILE_FORBIDDEN';
const FILE_UNAVAILABLE_MESSAGE = 'This file is not available right now. Please try again.';
const FILE_BUSY_MESSAGE = 'Too many tries. Please wait a while and try again.';

interface Envelope {
  success: boolean;
  data: unknown;
  error: { code: string; message: string } | null;
}

function fail(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ success: false, data: null, error: { code, message } } satisfies Envelope);
}

function unavailable(res: Response): void {
  fail(res, 503, 'MEMBERS_UNAVAILABLE', 'Sign-in is not available right now. Please try again.');
}

function isEnvelope(value: unknown): value is Envelope {
  return !!value && typeof value === 'object' && typeof (value as { success?: unknown }).success === 'boolean';
}

function boundedString(value: unknown, maxLength: number): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength ? value : null;
}

/** The site host this request was served on, without a port. Null when it is not a plain hostname. */
function siteHost(req: Request): string | null {
  const host = hostWithoutPort(req.headers.host);
  return HOST_SHAPE.test(host) ? host : null;
}

interface UpstreamCall {
  method: 'GET' | 'POST';
  path:
    | '/code' | '/verify' | '/session' | '/signout' | '/files/open'
    | '/courses/list' | '/courses/outline' | '/lessons/state' | '/lessons/done' | '/lessons/undo'
    | '/home'
    | '/community/boards' | '/community/board' | '/community/topic' | '/community/profile'
    | '/community/topics/create' | '/community/replies/create' | '/community/posts/edit' | '/community/posts/delete'
    | '/community/posts/report'
    | '/forms/submit'
    | '/agreements' | '/agreements/open' | '/agreements/sign';
  host: string;
  visitorIp: string | null;
  visitorAgent?: string | null;
  token?: string | null;
  // Every route sends flat text except the form send, whose answers are one object of label → answer.
  body?: Record<string, string | boolean | Record<string, unknown>>;
}

/**
 * One call to the app. Null means "not available": no secret configured, a network
 * failure, a timeout, or an answer that is not the agreed envelope.
 */
async function callApp(call: UpstreamCall): Promise<{ status: number; envelope: Envelope; retryAfter: string | null } | null> {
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

function noStore(_req: Request, res: Response, next: NextFunction): void {
  res.set('Cache-Control', 'no-store');
  next();
}

// Everything under /_members/community, as the router sees it under /_members.
const COMMUNITY_SUBPATH = /^\/community(?:\/|$)/i;

/**
 * Every answer about the community is private to one member, never cached and never indexed: the
 * app's answer, a refusal made here, and a refusal by the checks that run before a route is reached
 * (another site's write, a body that is too large). Set first, so no later step can answer without it.
 */
function communityPrivate(req: Request, res: Response, next: NextFunction): void {
  if (COMMUNITY_SUBPATH.test(req.path)) {
    res.set('Cache-Control', 'private, no-store').set('X-Robots-Tag', 'noindex, nofollow').vary('Cookie');
  }
  next();
}

// The DELETE routes (undo a lesson's done mark; delete her own post), as the router sees them under /_members.
// Matched case-blind with an optional trailing slash, as Express matches the route itself.
const LESSON_DONE_SUBPATH = /^\/lessons\/[^/]+\/done\/?$/i;
const COMMUNITY_POST_SUBPATH = /^\/community\/posts\/[^/]+\/?$/i;

/** True for a write this router serves: every POST, the lesson-done DELETE and the post DELETE. */
function isWrite(req: Request): boolean {
  if (req.method === 'POST') return true;
  return req.method === 'DELETE' && (LESSON_DONE_SUBPATH.test(req.path) || COMMUNITY_POST_SUBPATH.test(req.path));
}

// The three POST routes that carry a member's post. Only these get the larger body cap.
const COMMUNITY_LARGE_BODY_SUBPATHS = [
  /^\/community\/boards\/[^/]+\/topics\/?$/i,
  /^\/community\/topics\/[^/]+\/replies\/?$/i,
  COMMUNITY_POST_SUBPATH,
];

// The members-only form send. Only this route gets the form-answer body cap.
const FORM_SEND_SUBPATH = /^\/forms\/submit\/?$/i;

const smallJsonBody = express.json({ limit: BODY_LIMIT, type: 'application/json' });
const communityWriteJsonBody = express.json({ limit: COMMUNITY_WRITE_BODY_LIMIT, type: 'application/json' });
const formSendJsonBody = express.json({ limit: FORM_SEND_BODY_LIMIT, type: 'application/json' });

/**
 * 8 KiB for every route; 24 KiB only for a POST that carries a post; 256 KiB only for the
 * members-only form send. Runs after the same-site check.
 */
function parseJsonBody(req: Request, res: Response, next: NextFunction): void {
  if (req.method === 'POST' && FORM_SEND_SUBPATH.test(req.path)) {
    formSendJsonBody(req, res, next);
    return;
  }
  const isLarge = req.method === 'POST' && COMMUNITY_LARGE_BODY_SUBPATHS.some((shape) => shape.test(req.path));
  (isLarge ? communityWriteJsonBody : smallJsonBody)(req, res, next);
}

/**
 * Cross-site defence for every write: see isSameSiteJsonPost. Runs before the body is read.
 * Any other DELETE is left to answer 404 below, as it always has.
 */
function requireSameSiteJsonPost(req: Request, res: Response, next: NextFunction): void {
  if (!isWrite(req)) {
    next();
    return;
  }
  const origin = Array.isArray(req.headers.origin) ? req.headers.origin[0] : req.headers.origin;
  if (!isSameSiteJsonPost({ origin, host: req.headers.host, contentType: req.headers['content-type'] })) {
    fail(res, 403, 'FORBIDDEN', 'This request is not allowed.');
    return;
  }
  next();
}

function context(req: Request, res: Response): { host: string; visitorIp: string | null } | null {
  const host = siteHost(req);
  if (!host) {
    fail(res, 400, 'INVALID_REQUEST', 'This request is not valid.');
    return null;
  }
  return { host, visitorIp: resolveVisitorIp(req.socket.remoteAddress, req.headers['x-forwarded-for']) };
}

export const membersRouter = Router();

membersRouter.use('/_members', noStore, communityPrivate, requireSameSiteJsonPost, parseJsonBody);

membersRouter.post('/_members/code', async (req: Request, res: Response) => {
  const ctx = context(req, res);
  if (!ctx) return;
  const email = boundedString(req.body?.email, MAX_EMAIL_LENGTH);
  if (!email) {
    fail(res, 400, 'INVALID_REQUEST', 'Enter your email address.');
    return;
  }

  const result = await callApp({ method: 'POST', path: '/code', ...ctx, body: { email } });
  if (!result) {
    unavailable(res);
    return;
  }
  res.status(result.status).json(result.envelope);
});

membersRouter.post('/_members/verify', async (req: Request, res: Response) => {
  const ctx = context(req, res);
  if (!ctx) return;
  const email = boundedString(req.body?.email, MAX_EMAIL_LENGTH);
  const code = boundedString(req.body?.code, MAX_CODE_LENGTH);
  if (!email || !code) {
    fail(res, 400, 'INVALID_REQUEST', 'Enter your email address and the code we sent you.');
    return;
  }
  const body: Record<string, string> = { email, code };
  const next = boundedString(req.body?.next, MAX_NEXT_LENGTH);
  if (next) body.next = safeNextPath(next);

  const result = await callApp({ method: 'POST', path: '/verify', ...ctx, body });
  if (!result) {
    unavailable(res);
    return;
  }
  if (result.status !== 200 || !result.envelope.success) {
    // A refusal carries no token. Rebuilt rather than passed through so nothing extra can ride along.
    res.status(result.status === 200 ? 502 : result.status).json({ success: false, data: null, error: result.envelope.error ?? null });
    return;
  }

  const data = result.envelope.data as { token?: unknown; next?: unknown } | null;
  if (!data || !isValidMemberToken(data.token)) {
    console.warn('[members] /verify answered 200 without a usable session');
    unavailable(res);
    return;
  }

  res.append('Set-Cookie', buildMemberCookie(data.token, req.headers.host));
  res.status(200).json({ success: true, data: { next: safeNextPath(data.next) }, error: null } satisfies Envelope);
});

membersRouter.get('/_members/session', async (req: Request, res: Response) => {
  res.vary('Cookie');
  const token = readMemberToken(req.headers.cookie);
  // No cookie means not signed in. Answered here so an ordinary visitor costs the app nothing.
  if (!token) {
    res.status(200).json({ success: true, data: { signedIn: false, firstName: null }, error: null } satisfies Envelope);
    return;
  }
  const ctx = context(req, res);
  if (!ctx) return;

  const result = await callApp({ method: 'GET', path: '/session', ...ctx, token });
  if (!result) {
    unavailable(res);
    return;
  }
  res.status(result.status).json(result.envelope);
});

membersRouter.post('/_members/signout', async (req: Request, res: Response) => {
  const token = readMemberToken(req.headers.cookie);
  const host = siteHost(req);
  // Ask the app to revoke the session, then clear the cookie whatever the app said:
  // the visitor asked to be signed out of this browser.
  if (token && host) {
    await callApp({
      method: 'POST',
      path: '/signout',
      host,
      visitorIp: resolveVisitorIp(req.socket.remoteAddress, req.headers['x-forwarded-for']),
      token,
    });
  }
  res.append('Set-Cookie', buildClearMemberCookie(req.headers.host));
  res.status(200).json({ success: true, data: { signedOut: true }, error: null } satisfies Envelope);
});

/** The signed link in an allowed answer, or null when the answer does not carry a usable one. */
function signedLinkFrom(envelope: Envelope): string | null {
  const url = (envelope.data as { url?: unknown } | null)?.url;
  return envelope.success && typeof url === 'string' && SIGNED_LINK_SHAPE.test(url) ? url : null;
}

/**
 * A library file's stable address. The app is asked every time, signed in or not, so a
 * site with members off answers 404 here exactly as the app does. The member is whoever
 * the session cookie belongs to; nothing in the address names one.
 */
membersRouter.get(`${FILES_PATH}:id`, async (req: Request, res: Response) => {
  res.set('Cache-Control', 'private, no-store').set('X-Robots-Tag', 'noindex, nofollow').vary('Cookie');
  const fileId = String(req.params.id).toLowerCase();
  const host = siteHost(req);
  if (!host || !FILE_ID_SHAPE.test(fileId)) {
    res.status(404).type('html').send(pageNotFoundPage());
    return;
  }

  const result = await callApp({
    method: 'POST',
    path: '/files/open',
    host,
    visitorIp: resolveVisitorIp(req.socket.remoteAddress, req.headers['x-forwarded-for']),
    token: readMemberToken(req.headers.cookie),
    body: { fileId },
  });
  if (!result) {
    res.status(503).type('text/plain').send(FILE_UNAVAILABLE_MESSAGE);
    return;
  }

  const { status, envelope } = result;
  const link = status === 200 ? signedLinkFrom(envelope) : null;
  if (link) {
    // An empty body: the link is in the Location header only, not repeated in redirect text.
    res.status(302).set('Location', link).end();
    return;
  }
  if (status === 401) {
    res.redirect(302, buildSignInRedirect(`${FILES_PATH}${fileId}`));
    return;
  }
  // 400 is the app refusing the id's shape: to a visitor that is the same as a file that is not there.
  if (status === 404 || status === 400) {
    res.status(404).type('html').send(pageNotFoundPage());
    return;
  }
  if (status === 403 && envelope.error?.code === FILE_FORBIDDEN_CODE) {
    res.status(403).type('html').send(memberForbiddenPage());
    return;
  }
  if (status === 429) {
    res.status(429).type('text/plain').send(FILE_BUSY_MESSAGE);
    return;
  }
  res.status(503).type('text/plain').send(FILE_UNAVAILABLE_MESSAGE);
});

// ---------------------------------------------------------------------------
// Courses
// ---------------------------------------------------------------------------

// Must match SITE_COURSE_SLUG_PATTERN and SITE_COURSE_SLUG_MAX_LENGTH in the app's config/siteCourses.ts.
const COURSE_SLUG_SHAPE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const COURSE_SLUG_MAX_LENGTH = 120;

type CourseCall = Extract<UpstreamCall['path'], '/courses/list' | '/courses/outline' | '/lessons/state' | '/lessons/done' | '/lessons/undo' | '/home'>;

function notFound(res: Response): void {
  fail(res, 404, 'NOT_FOUND', 'Not found.');
}

/**
 * Ask the app on behalf of whoever the session cookie belongs to, and pass its answer
 * through. The app is asked signed in or not, so a site with courses off answers 404 here
 * exactly as the app does.
 */
async function forwardCourseCall(req: Request, res: Response, path: CourseCall, body: Record<string, string> = {}): Promise<void> {
  res.set('Cache-Control', 'private, no-store').vary('Cookie');
  const ctx = context(req, res);
  if (!ctx) return;
  const result = await callApp({ method: 'POST', path, ...ctx, token: readMemberToken(req.headers.cookie), body });
  if (!result) {
    unavailable(res);
    return;
  }
  res.status(result.status).json(result.envelope);
}

/** A course slug from the address, or null when it is not one. */
function courseSlug(raw: string): string | null {
  return raw.length <= COURSE_SLUG_MAX_LENGTH && COURSE_SLUG_SHAPE.test(raw) ? raw : null;
}

/** A post id from the address, lower case, or null when it is not one. */
function postId(raw: string): string | null {
  const id = raw.toLowerCase();
  return FILE_ID_SHAPE.test(id) ? id : null;
}

// The member home's content. Forwarded like a course read: the session cookie's token goes to the
// app, which answers only what this member may see. Private and never cached, signed in or not.
membersRouter.get('/_members/home', async (req: Request, res: Response) => {
  res.set('X-Robots-Tag', 'noindex, nofollow');
  await forwardCourseCall(req, res, '/home');
});

membersRouter.get('/_members/courses', async (req: Request, res: Response) => {
  await forwardCourseCall(req, res, '/courses/list');
});

membersRouter.get('/_members/courses/:slug', async (req: Request, res: Response) => {
  const slug = courseSlug(String(req.params.slug));
  if (!slug) {
    notFound(res);
    return;
  }
  await forwardCourseCall(req, res, '/courses/outline', { slug });
});

membersRouter.get('/_members/lessons/:postId', async (req: Request, res: Response) => {
  const id = postId(String(req.params.postId));
  if (!id) {
    notFound(res);
    return;
  }
  await forwardCourseCall(req, res, '/lessons/state', { postId: id });
});

membersRouter.post('/_members/lessons/:postId/done', async (req: Request, res: Response) => {
  const id = postId(String(req.params.postId));
  if (!id) {
    notFound(res);
    return;
  }
  await forwardCourseCall(req, res, '/lessons/done', { postId: id });
});

membersRouter.delete('/_members/lessons/:postId/done', async (req: Request, res: Response) => {
  const id = postId(String(req.params.postId));
  if (!id) {
    notFound(res);
    return;
  }
  await forwardCourseCall(req, res, '/lessons/undo', { postId: id });
});

// ---------------------------------------------------------------------------
// Boards, topics and replies
// ---------------------------------------------------------------------------

type CommunityCall = Extract<UpstreamCall['path'], `/community/${string}`>;

// Raw caps before the app cleans and measures the text. Must match RAW_TEXT_CAP in the app's
// validation/siteMembersPublic.schemas.ts (twice the 4,000-character post limit).
const COMMUNITY_RAW_TEXT_MAX_LENGTH = 8000;
const COMMUNITY_PAGE_SHAPE = /^[1-9][0-9]{0,4}$/;
const COMMUNITY_AGREE_VALUE = 'yes';
// A report's reason is one short fixed word. The app owns the list; this only refuses what cannot be one.
const COMMUNITY_REASON_SHAPE = /^[a-z_]{1,24}$/;

/**
 * Ask the app about the community for whoever the session cookie belongs to, and pass its answer
 * through with its status and, when it says so, how long to wait. Private, never cached, never indexed,
 * signed in or not (`communityPrivate`). The app is asked every time, so a site with boards off answers
 * 404 here as the app does.
 */
async function forwardCommunityCall(req: Request, res: Response, path: CommunityCall, body: Record<string, string> = {}): Promise<void> {
  const ctx = context(req, res);
  if (!ctx) return;
  const result = await callApp({ method: 'POST', path, ...ctx, token: readMemberToken(req.headers.cookie), body });
  if (!result) {
    unavailable(res);
    return;
  }
  if (result.retryAfter && /^[0-9]{1,6}$/.test(result.retryAfter)) res.set('Retry-After', result.retryAfter);
  res.status(result.status).json(result.envelope);
}

/** A refusal before the app is asked. `communityPrivate` already set the same headers as an answer from it. */
function communityRefusal(res: Response, status: 400 | 404): void {
  if (status === 404) notFound(res);
  else fail(res, 400, 'INVALID_REQUEST', 'This request is not valid.');
}

/** `?page=` as the app expects it: digits only, or absent. Anything else is treated as absent. */
function pageOf(req: Request): Record<string, string> {
  const raw = req.query.page;
  return typeof raw === 'string' && COMMUNITY_PAGE_SHAPE.test(raw) ? { page: raw } : {};
}

/** A text field a member typed: a non-empty string under the raw cap, or null. */
function communityText(value: unknown): string | null {
  return boundedString(value, COMMUNITY_RAW_TEXT_MAX_LENGTH);
}

membersRouter.get('/_members/community', async (req: Request, res: Response) => {
  await forwardCommunityCall(req, res, '/community/boards');
});

membersRouter.get('/_members/community/boards/:boardId', async (req: Request, res: Response) => {
  const boardId = postId(String(req.params.boardId));
  if (!boardId) {
    communityRefusal(res, 404);
    return;
  }
  await forwardCommunityCall(req, res, '/community/board', { boardId, ...pageOf(req) });
});

membersRouter.get('/_members/community/topics/:topicId', async (req: Request, res: Response) => {
  const topicId = postId(String(req.params.topicId));
  if (!topicId) {
    communityRefusal(res, 404);
    return;
  }
  await forwardCommunityCall(req, res, '/community/topic', { topicId, ...pageOf(req) });
});

membersRouter.post('/_members/community/profile', async (req: Request, res: Response) => {
  const displayName = communityText(req.body?.displayName);
  if (!displayName) {
    communityRefusal(res, 400);
    return;
  }
  const body: Record<string, string> = { displayName };
  if (req.body?.agree === COMMUNITY_AGREE_VALUE) body.agree = COMMUNITY_AGREE_VALUE;
  await forwardCommunityCall(req, res, '/community/profile', body);
});

membersRouter.post('/_members/community/boards/:boardId/topics', async (req: Request, res: Response) => {
  const boardId = postId(String(req.params.boardId));
  if (!boardId) {
    communityRefusal(res, 404);
    return;
  }
  const title = communityText(req.body?.title);
  const text = communityText(req.body?.body);
  if (!title || !text) {
    communityRefusal(res, 400);
    return;
  }
  await forwardCommunityCall(req, res, '/community/topics/create', { boardId, title, body: text });
});

membersRouter.post('/_members/community/topics/:topicId/replies', async (req: Request, res: Response) => {
  const topicId = postId(String(req.params.topicId));
  if (!topicId) {
    communityRefusal(res, 404);
    return;
  }
  const text = communityText(req.body?.body);
  if (!text) {
    communityRefusal(res, 400);
    return;
  }
  await forwardCommunityCall(req, res, '/community/replies/create', { topicId, body: text });
});

membersRouter.post('/_members/community/posts/:postId', async (req: Request, res: Response) => {
  const id = postId(String(req.params.postId));
  if (!id) {
    communityRefusal(res, 404);
    return;
  }
  const text = communityText(req.body?.body);
  if (!text) {
    communityRefusal(res, 400);
    return;
  }
  const body: Record<string, string> = { postId: id, body: text };
  // The title counts only when the post opens its topic; the app ignores it otherwise.
  const title = communityText(req.body?.title);
  if (title) body.title = title;
  await forwardCommunityCall(req, res, '/community/posts/edit', body);
});

membersRouter.delete('/_members/community/posts/:postId', async (req: Request, res: Response) => {
  const id = postId(String(req.params.postId));
  if (!id) {
    communityRefusal(res, 404);
    return;
  }
  await forwardCommunityCall(req, res, '/community/posts/delete', { postId: id });
});

// A member reports another member's post. A write like the others: same-site JSON only, the 8 KiB body
// cap, private and never cached. Only the post's id and the reason go on; who reports is the session's.
membersRouter.post('/_members/community/posts/:postId/report', async (req: Request, res: Response) => {
  const id = postId(String(req.params.postId));
  if (!id) {
    communityRefusal(res, 404);
    return;
  }
  const reason = req.body?.reason;
  if (typeof reason !== 'string' || !COMMUNITY_REASON_SHAPE.test(reason)) {
    communityRefusal(res, 400);
    return;
  }
  await forwardCommunityCall(req, res, '/community/posts/report', { postId: id, reason });
});

// ---------------------------------------------------------------------------
// Members-only forms
// ---------------------------------------------------------------------------

// Must match siteMemberFormSendSchema in the app's validation/siteMembersPublic.schemas.ts.
const FORM_NAME_MAX_LENGTH = 200;
const FORM_TYPE_MAX_LENGTH = 64;
const FORM_SOURCE_LABEL_MAX_LENGTH = 100;
const FORM_REFERRER_MAX_LENGTH = 2048;

/** A plain object of answers (not an array, not null), or null. The app cleans and bounds each answer. */
function formContents(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/**
 * One answer to a members-only form. Who sends it is the session's, never read from the body. The two
 * first-touch fields are dropped, not refused, when out of bounds, as the app does: a long tracking
 * value must never cost a member's answer.
 */
membersRouter.post('/_members/forms/submit', async (req: Request, res: Response) => {
  res.set('Cache-Control', 'private, no-store').set('X-Robots-Tag', 'noindex, nofollow').vary('Cookie');
  const formId = typeof req.body?.formId === 'string' ? postId(req.body.formId) : null;
  const formName = boundedString(typeof req.body?.formName === 'string' ? req.body.formName.trim() : null, FORM_NAME_MAX_LENGTH);
  const contents = formContents(req.body?.contents);
  if (!formId || !formName || !contents) {
    fail(res, 400, 'INVALID_REQUEST', 'This request is not valid.');
    return;
  }

  const body: Record<string, string | Record<string, unknown>> = { formId, formName, contents };
  const formVersionId = typeof req.body?.formVersionId === 'string' ? postId(req.body.formVersionId) : null;
  if (formVersionId) body.formVersionId = formVersionId;
  const formType = boundedString(req.body?.formType, FORM_TYPE_MAX_LENGTH);
  if (formType) body.formType = formType;
  const utmSource = boundedString(req.body?.utm_source, FORM_SOURCE_LABEL_MAX_LENGTH);
  if (utmSource) body.utm_source = utmSource;
  const referrer = boundedString(req.body?.first_touch_referrer, FORM_REFERRER_MAX_LENGTH);
  if (referrer) body.first_touch_referrer = referrer;

  const ctx = context(req, res);
  if (!ctx) return;
  const result = await callApp({ method: 'POST', path: '/forms/submit', ...ctx, token: readMemberToken(req.headers.cookie), body });
  if (!result) {
    unavailable(res);
    return;
  }
  if (result.retryAfter && /^[0-9]{1,6}$/.test(result.retryAfter)) res.set('Retry-After', result.retryAfter);
  res.status(result.status).json(result.envelope);
});

// A document hash as the app sends it: 64 lower-case hex characters.
const DOCUMENT_HASH_SHAPE = /^[0-9a-f]{64}$/;
// Must match the app's typed-name limit for an agreement signature.
const SIGNER_NAME_MAX_LENGTH = 200;

/** Forward one agreement call with her session token. The answer is hers alone: never cached or indexed. */
async function forwardAgreementCall(
  req: Request,
  res: Response,
  path: '/agreements' | '/agreements/open' | '/agreements/sign',
  body: Record<string, string | boolean>,
): Promise<void> {
  const ctx = context(req, res);
  if (!ctx) return;
  const agent = path === '/agreements/sign' ? (req.get('user-agent') ?? '').slice(0, VISITOR_AGENT_MAX_LENGTH) : '';
  const result = await callApp({
    method: 'POST', path, ...ctx, visitorAgent: agent || null, token: readMemberToken(req.headers.cookie), body,
  });
  if (!result) {
    unavailable(res);
    return;
  }
  if (result.retryAfter && /^[0-9]{1,6}$/.test(result.retryAfter)) res.set('Retry-After', result.retryAfter);
  res.status(result.status).json(result.envelope);
}

function agreementPrivate(res: Response): void {
  res.set('Cache-Control', 'private, no-store').set('X-Robots-Tag', 'noindex, nofollow').vary('Cookie');
}

membersRouter.post('/_members/agreements', async (req: Request, res: Response) => {
  agreementPrivate(res);
  await forwardAgreementCall(req, res, '/agreements', {});
});

membersRouter.post('/_members/agreements/open', async (req: Request, res: Response) => {
  agreementPrivate(res);
  const id = typeof req.body?.id === 'string' ? postId(req.body.id) : null;
  if (!id) {
    fail(res, 404, 'AGREEMENT_NOT_FOUND', 'This agreement is not available.');
    return;
  }
  await forwardAgreementCall(req, res, '/agreements/open', { id });
});

membersRouter.post('/_members/agreements/sign', async (req: Request, res: Response) => {
  agreementPrivate(res);
  const id = typeof req.body?.id === 'string' ? postId(req.body.id) : null;
  if (!id) {
    fail(res, 404, 'AGREEMENT_NOT_FOUND', 'This agreement is not available.');
    return;
  }
  const documentSha256 = typeof req.body?.documentSha256 === 'string' && DOCUMENT_HASH_SHAPE.test(req.body.documentSha256)
    ? req.body.documentSha256
    : null;
  const typedName = boundedString(typeof req.body?.typedName === 'string' ? req.body.typedName.trim() : null, SIGNER_NAME_MAX_LENGTH);
  if (!documentSha256 || req.body?.hasConsented !== true || !typedName) {
    fail(res, 400, 'INVALID_REQUEST', 'Tick the box and type your full name to sign.');
    return;
  }
  await forwardAgreementCall(req, res, '/agreements/sign', { id, documentSha256, hasConsented: true, typedName });
});

// Anything else under /_members is not a page: never let it fall through to the site route.
membersRouter.all(['/_members', '/_members/*'], (_req: Request, res: Response) => {
  fail(res, 404, 'NOT_FOUND', 'Not found.');
});

// Body-parser refusals (too large, not JSON) answer in the same envelope, not the HTML error page.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
membersRouter.use('/_members', (err: Error & { status?: number; type?: string }, _req: Request, res: Response, _next: NextFunction) => {
  if (err.type === 'entity.too.large') {
    fail(res, 413, 'INVALID_REQUEST', 'This request is too large.');
    return;
  }
  if (err.status === 400) {
    fail(res, 400, 'INVALID_REQUEST', 'This request is not valid.');
    return;
  }
  console.error('[members] route error:', err.name);
  unavailable(res);
});
