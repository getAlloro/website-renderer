/** Resolve app identity before public redirects, APIs, imports and site cache access. */
import { randomBytes } from 'node:crypto';
import { SECURITY_HEADERS } from '../middleware/securityHeaders';
import type { Request, Response, NextFunction } from 'express';
import { getApiBaseUrl } from '../lib/apiBaseUrl';
import { buildClearMemberCookie, buildSignInRedirect, isLocalHost, isSafeNextPath, readMemberToken, resolveVisitorIp } from '../middleware/memberSession';
import {
  appBindingForHost, applicationForm, exactHost, generatedName, type AppBinding,
} from '../services/organization-app.service';
import { decidePageGate, resolvePostGate, findGatedPost, getMemberForSession, getPageAccess, hashSessionToken, listGatedPosts } from '../services/member-access.service';
import { appAssetRoot, appRelease, type AppPackage } from '../services/organization-app-releases';
import { appLesson, appPageSections, cleanAppContent } from '../services/organization-app-content.service';
import { renderOrganizationAppPage } from '../services/organization-app-page.service';
import { resolveFormBlocks } from '../services/form.service';
import { guardianKind, type GuardianKind } from './guardian';
import { callApp, isCompleteEnvelope, siteHost } from './member-forwarding';
import { membersRouter } from './members';
import { REVIEW_API, reviewSession } from './app-review';

// Managed addresses remain closed even if their access rows have been withdrawn.
// Other slugs (including public pages such as /member-stories) use their own published access rules.
const MEMBER_PATHS = new Set([
  '/members', '/member-login', '/member-apply', '/member-home', '/member-courses', '/member-community',
  '/member-agreements', '/member-workspaces', '/member-profile', '/member-schedule', '/member-events',
  '/member-forms', '/member-plans', '/member-billing', '/member-check-in', '/member-assets', '/member-book',
  '/member-book-your-session', '/member-guide', '/member-next-steps', '/member-brand', '/member-studio', '/member-give-back',
]);
const MEMBER_API = /^\/_members(?:\/|$)/i;

function managedPath(path: string): boolean {
  return MEMBER_PATHS.has(path) || /^\/member-join\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(path);
}

function safePagePath(path: string): boolean {
  return isSafeNextPath(path) && /^\/[\w.-]+(?:\/[\w.-]+)*$/.test(path) && !/(?:^|\/)\.{1,2}(?:\/|$)/.test(path);
}

function privateResponse(res: Response): void {
  res.set('Cache-Control', 'private, no-store').set('X-Robots-Tag', 'noindex, nofollow')
    .set('Referrer-Policy', 'no-referrer').vary('Cookie');
}

function deny(res: Response, status = 404): void {
  privateResponse(res);
  res.status(status).end();
}

/** A closed legacy sign-in is not a working login form. No supplied links, query text or external assets. */
function unavailable(req: Request, res: Response, path: string): void {
  if (req.method !== 'GET' || !['/member-login', '/members'].includes(path) || !req.accepts('html')) {
    return deny(res, 503);
  }
  privateResponse(res);
  res.status(503).type('html').send(`<!doctype html><html lang="en"><head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Member sign-in is temporarily unavailable</title>
    <style>body{background:#f8fafc;color:#17212a;font:1.125rem/1.6 system-ui,sans-serif;margin:0}
    main{max-width:34rem;margin:12vh auto 0;padding:1.5rem}h1{font-size:1.75rem;line-height:1.2}</style></head>
    <body><main><h1>Member sign-in is temporarily unavailable</h1>
    <p>Please try again later. If you need help, contact your membership team using the details in your welcome email.</p>
    <p>Keep your sign-in code private.</p></main></body></html>`);
}

function canonicalOrigin(req: Request, hostname: string): string | null {
  if (exactHost(hostname) !== hostname) return null;
  if (!isLocalHost(hostname)) return 'https://' + hostname;
  if (process.env.ALLORO_WORKTREE_TEST_MODE !== 'true' || !req.socket.localPort) return null;
  return 'http://' + hostname + ':' + req.socket.localPort;
}

function configuredApplication(binding: AppBinding, path: string): boolean {
  return (binding.guardianApplication === path || binding.adultApplication === path)
    && path !== '/member-login' && path !== '/member-home' && /^\/[a-z0-9-]+(?:\/[a-z0-9-]+)*$/.test(path);
}

async function isProtected(binding: AppBinding, path: string): Promise<boolean> {
  if (managedPath(path) || configuredApplication(binding, path)) return true;
  if (await getPageAccess(binding.projectId, path)) return true;
  const parts = path.split('/').filter(Boolean);
  if (parts.length !== 2) return false;
  const gated = await listGatedPosts({ id: binding.projectId, members_enabled: true });
  return !!findGatedPost(gated, parts[0], parts[1]);
}

/** Only these display choices can cross domains or survive a login. Credentials and URLs never do. */
function viewQuery(query: Record<string, unknown>, path: string): string {
  const options = new URLSearchParams();
  if (path === '/member-login' && query.dashboard === '1') options.set('dashboard', '1');
  const allowed = path === '/member-courses' || path.split('/').length === 3 ? ['course'] : path === '/member-community' ? ['board', 'topic'] : [];
  for (const key of allowed) {
    const value = query[key];
    if (typeof value === 'string' && /^[a-z0-9-]{1,120}$/i.test(value)) options.set(key, value);
  }
  return options.size ? '?' + options.toString() : '';
}

/** Rebuild a trusted, local return address from an old login link. Never relay the original query. */
async function legacyDestination(req: Request, binding: AppBinding, path: string): Promise<string> {
  const target = path === '/members' || !safePagePath(path) ? '/member-home' : path;
  const options = viewQuery(req.query, target);
  const resume = req.query.next;
  if (target !== '/member-login' || options || !isSafeNextPath(resume)) return target + options;
  const [requested, query] = resume.split('?', 2);
  const page = requested.toLowerCase().replace(/\/+$/, '');
  if (!safePagePath(page) || page === '/member-login' || page === '/member-apply' || configuredApplication(binding, page)
    || MEMBER_API.test(page) || !await isProtected(binding, page)) return target;
  const params = new URLSearchParams(query);
  const display = Object.fromEntries([...params].filter(([key]) => params.getAll(key).length === 1));
  return buildSignInRedirect(page === '/members' ? '/member-home' : page, viewQuery(display, page));
}

/** Some published lessons are open on the site. Only admit them here through an unlocked native outline. */
async function openCourseLesson(req: Request, token: string, slug: string, path: string): Promise<boolean> {
  const host = siteHost(req);
  if (!host) return false;
  const result = await callApp({
    method: 'POST', path: '/courses/outline', host, token, body: { slug },
    visitorIp: resolveVisitorIp(req.socket.remoteAddress, req.headers['x-forwarded-for']),
  });
  if (!result || result.status !== 200 || !result.envelope.success || !isCompleteEnvelope(result.envelope)) return false;
  const data = result.envelope.data as {
    course?: { slug?: unknown }; lessons?: { href?: unknown; locked?: unknown }[];
  } | null;
  return data?.course?.slug === slug && Array.isArray(data.lessons)
    && data.lessons.some(lesson => lesson?.href === path && lesson.locked === false);
}

function contentPolicy(res: Response, restricted: boolean): string {
  const nonce = randomBytes(20).toString('base64');
  const origin = new URL(getApiBaseUrl()).origin;
  const scripts = "script-src 'nonce-" + nonce + "' " + origin + '/api/imports/';
  const connect = "connect-src 'self'" + (restricted ? '' : ' ' + origin);
  res.set('Content-Security-Policy', [
    SECURITY_HEADERS['Content-Security-Policy'], scripts, connect, "frame-src 'none'", "form-action 'self'",
  ].join('; '));
  return nonce;
}

/** Only fixed app-owned resources are served at these addresses. No paths are read off disk. */
function appAsset(res: Response, path: string, pkg: AppPackage): void {
  const root = appAssetRoot(pkg);
  if (path === root + 'app.css') res.type('css').send(pkg.css);
  else if (path === root + 'app.js') res.type('js').send(pkg.js);
  else deny(res);
}

const ACCOUNT_PATHS = new Set(['/_members/code', '/_members/verify', '/_members/session', '/_members/signout']);

async function appDocument(req: Request, res: Response, binding: AppBinding, path: string, pkg: AppPackage): Promise<void> {
  privateResponse(res);
  if (!binding.appId || !binding.settings || !binding.generation) return deny(res);
  if (MEMBER_API.test(path)) {
    if (pkg.release.kind !== 'base-camp' && !ACCOUNT_PATHS.has(path)) return deny(res);
    membersRouter(req, res, error => deny(res, error ? 503 : 404));
    return;
  }
  if (!['GET', 'HEAD'].includes(req.method)) return deny(res, 405);
  if (path.startsWith('/app-assets/')) return appAsset(res, path, pkg);
  if (path === '/' || path === '/members') path = '/member-home';
  if (!safePagePath(path)) return deny(res);
  const standalone = pkg.release.kind !== 'base-camp';
  if (standalone && path !== '/member-home' && path !== '/member-login') return deny(res);
  const configured = configuredApplication(binding, path);
  const inquiry = configured && binding.guardianApplication === path;
  let guardian: GuardianKind | undefined;
  let application: string | undefined;
  let content: string | undefined;
  let enrollment = false;
  if (inquiry || path === '/member-login') {
    // The app's fixed entry points never read website sections.
  } else if (path === '/member-apply' || configured) {
    const id = await applicationForm(binding.projectId);
    if (!id) return deny(res);
    application = cleanAppContent(await resolveFormBlocks("{{ form_block id='" + id + "' }}", binding.projectId), binding.sourceHost);
    if (!application.trim()) return deny(res);
  } else {
    const token = readMemberToken(req.headers.cookie);
    const scope = { id: binding.appId, generation: binding.generation, organizationId: binding.organizationId };
    const rule = await getPageAccess(binding.projectId, path);
    const utility = path === '/member-billing' || /^\/member-(?:plans|join\/[a-z0-9-]+)$/.test(path);
    const parts = path.split('/');
    const post = parts.length === 3 && !utility ? await resolvePostGate(
      { id: binding.projectId, members_enabled: true }, parts[1], parts[2], () => token, scope,
    ) : null;
    const slug = req.query.course;
    const course = !rule && !post?.access && !utility && binding.coursesEnabled && parts.length === 3
      && typeof slug === 'string' && slug.length <= 120 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) && slug;
    if (!rule && !post?.access && path !== '/member-home' && !utility && !course) return deny(res);
    const member = token ? await getMemberForSession(binding.projectId, hashSessionToken(token), scope) : null;
    enrollment = utility && !rule && path !== '/member-billing';
    if (!member && !enrollment) {
      if (token) res.append('Set-Cookie', buildClearMemberCookie(req.headers.host));
      res.redirect(302, buildSignInRedirect(path, viewQuery(req.query, path)));
      return;
    }
    if (path !== req.path) {
      res.redirect(302, path + viewQuery(req.query, path));
      return;
    }
    if ((rule && decidePageGate({ access: rule, member, isMembersEnabled: true }) !== 'allow') ||
      (post?.access && post.decision !== 'allow')) return deny(res, 403);
    if (member?.guardianRestricted) {
      if (standalone) return deny(res, 403);
      const kind = await guardianKind(req);
      if (!kind || (kind === 'lesson' && (!post?.access || !binding.coursesEnabled))) return deny(res, 403);
      guardian = kind;
    }
    if (course && (!token || !await openCourseLesson(req, token, course, path))) return deny(res);
    if (post?.access || course) {
      content = await appLesson(binding, path, post?.access?.postId) ?? undefined;
      if (!content) return deny(res);
    } else if (path !== '/member-home' && (!guardian || guardian === 'form' || guardian === 'detail')) {
      content = await appPageSections(binding, path) ?? undefined;
      if (!content || (utility && !content.includes('data-alloro-memberships='))) return deny(res);
    }
  }
  const nonce = contentPolicy(res, !!guardian || inquiry);
  res.type('html').send(renderOrganizationAppPage({
    path, displayName: binding.displayName, projectId: binding.projectId, apiBaseUrl: getApiBaseUrl(),
    settings: binding.settings, modules: binding.modules, guardian, application, inquiry, content, enrollment, nonce,
  }, pkg));
}

/** Stay on the website origin and use its ordinary sign-in. Never read website sections or cache a draft. */
async function reviewDocument(req: Request, res: Response): Promise<void> {
  privateResponse(res);
  if (req.method !== 'GET') return deny(res, 405);
  const { status, pkg } = await reviewSession(req);
  if (status === 401) {
    res.redirect(302, buildSignInRedirect('/member-home', '?app-review=1'));
    return;
  }
  if (status !== 200 || !pkg) return deny(res, status === 200 ? 503 : status);
  res.type('html').send(renderOrganizationAppPage({
    review: true, nonce: contentPolicy(res, true), apiBaseUrl: getApiBaseUrl(),
  }, pkg));
}

/** No redirect of write requests, tokens, return URLs or unknown query parameters. */
export async function organizationAppRoute(req: Request, res: Response, next: NextFunction): Promise<void> {
  const host = exactHost(req.headers.host);
  if (!host) return deny(res);
  try {
    const binding = await appBindingForHost(host);
    // The legacy generic parser recognizes any *.sites.* suffix. Only our real suffix may name a generated site.
    if (!binding?.appHost && /^[^.]+[.]sites[.]/.test(host) && !generatedName(host)) return deny(res);
    if (!binding || !binding.appHost && binding.mode === 'website') {
      if (req.originalUrl === '/member-home?app-review=1') return await reviewDocument(req, res);
      return next();
    }
    if (REVIEW_API.test(req.path)) return deny(res);
    const normalized = req.path.replace(/\/+$/, '') || '/';
    const path = managedPath(normalized.toLowerCase()) ? normalized.toLowerCase() : normalized;
    const pkg = appRelease(binding.templateKey, binding.templateVersion);
    const available = !!pkg && binding.ready && binding.certificate && binding.hostname && binding.appId;
    if (binding.appHost) {
      if (!available || binding.hostname !== host || !canonicalOrigin(req, host)) return deny(res);
      return await appDocument(req, res, binding, path, pkg);
    }

    if (MEMBER_API.test(path)) return deny(res);
    if (!await isProtected(binding, path)) return next();
    if (!['GET', 'HEAD'].includes(req.method)) return deny(res, 405);
    const destination = available && binding.hostname && canonicalOrigin(req, binding.hostname);
    if (!destination || binding.hostname === host) return unavailable(req, res, path);
    privateResponse(res);
    if (readMemberToken(req.headers.cookie)) res.append('Set-Cookie', buildClearMemberCookie(req.headers.host));
    res.redirect(302, destination + await legacyDestination(req, binding, path));
  } catch {
    deny(res, 503);
  }
}

/** Caddy can obtain a certificate only after an exact app claim has passed ownership checks. */
export async function organizationAppCertificate(req: Request, res: Response, next: NextFunction): Promise<void> {
  const domain = req.query.domain;
  if (typeof domain !== 'string' || exactHost(domain) !== domain || isLocalHost(domain)) return deny(res);
  if (domain.includes('.sites.') && !generatedName(domain)) return deny(res);
  try {
    const binding = await appBindingForHost(domain);
    if (!binding?.appHost) return next();
    res.status(binding.certificate && appRelease(binding.templateKey, binding.templateVersion) ? 200 : 404).end();
  } catch {
    deny(res, 503);
  }
}
