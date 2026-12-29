/** Resolve app identity before public redirects, APIs, imports and site cache access. */
import type { Request, Response, NextFunction } from 'express';
import { getApiBaseUrl } from '../lib/apiBaseUrl';
import { buildClearMemberCookie, buildSignInRedirect, isLocalHost, readMemberToken } from '../middleware/memberSession';
import {
  appBindingForHost, applicationForm, exactHost, generatedName, type AppBinding,
} from '../services/organization-app.service';
import { findGatedPost, getMemberForSession, getPageAccess, hashSessionToken, listGatedPosts } from '../services/member-access.service';
import { renderOrganizationAppPage } from '../services/organization-app-page.service';
import { resolveFormBlocks } from '../services/form.service';
import { guardianKind, protectGuardianRender } from './guardian';
import { membersRouter } from './members';

const APP_PAGES = new Set(['/member-login', '/member-home', '/member-apply']);
const MEMBER_ENTRY = /^\/(?:members|member-[a-z0-9-]+)(?:\/|$)/i;
const MEMBER_API = /^\/_members(?:\/|$)/i;

function privateResponse(res: Response): void {
  res.set('Cache-Control', 'private, no-store').set('X-Robots-Tag', 'noindex, nofollow')
    .set('Referrer-Policy', 'no-referrer').vary('Cookie');
}

function deny(res: Response, status = 404): void {
  privateResponse(res);
  res.status(status).end();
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
  if (MEMBER_ENTRY.test(path) || configuredApplication(binding, path)) return true;
  if (await getPageAccess(binding.projectId, path)) return true;
  const parts = path.split('/');
  if (parts.length !== 3) return false;
  const gated = await listGatedPosts({ id: binding.projectId, members_enabled: true });
  return !!findGatedPost(gated, parts[1], parts[2]);
}

async function appDocument(req: Request, res: Response, binding: AppBinding, path: string): Promise<void> {
  privateResponse(res);
  if (!binding.appId || !binding.settings || !binding.generation) return deny(res);
  if (MEMBER_API.test(path)) {
    // Fixed routes only. The existing trusted transport always derives this app's exact Host.
    membersRouter(req, res, error => deny(res, error ? 503 : 404));
    return;
  }
  if (!['GET', 'HEAD'].includes(req.method)) return deny(res, 405);
  if (path === '/' || path === '/members') path = '/member-home';
  const configured = configuredApplication(binding, path);
  const inquiry = configured && binding.guardianApplication === path;
  if (!APP_PAGES.has(path) && !configured) return deny(res);
  let guardian = false;
  let applicationId: string | undefined;
  if (inquiry) {
    protectGuardianRender(res, 'application');
  } else if (path === '/member-apply' || configured) {
    applicationId = await applicationForm(binding.projectId) ?? undefined;
    if (!applicationId) return deny(res);
  } else if (path !== '/member-login') {
    const token = readMemberToken(req.headers.cookie);
    const member = token && await getMemberForSession(binding.projectId, hashSessionToken(token), {
      id: binding.appId, generation: binding.generation, organizationId: binding.organizationId,
    });
    if (!member) {
      if (token) res.append('Set-Cookie', buildClearMemberCookie(req.headers.host));
      res.redirect(302, buildSignInRedirect(path));
      return;
    }
    if (path !== req.path) {
      res.redirect(302, path);
      return;
    }
    const rule = await getPageAccess(binding.projectId, path);
    if (rule && (rule.requireGroups || rule.groupIds.length) && !rule.groupIds.some(id => member.groupIds.includes(id))) {
      return deny(res, 403);
    }
    if (member.guardianRestricted) {
      const kind = await guardianKind(req);
      if (!kind) return deny(res, 403);
      protectGuardianRender(res, kind);
      guardian = true;
    }
  }
  const html = renderOrganizationAppPage({
    path, displayName: binding.displayName, projectId: binding.projectId, apiBaseUrl: getApiBaseUrl(),
    settings: binding.settings, modules: binding.modules, guardian, applicationId, inquiry,
  });
  res.type('html').send(applicationId ? await resolveFormBlocks(html, binding.projectId) : html);
}

/** No redirect of write requests, tokens, return URLs or unknown query parameters. */
export async function organizationAppRoute(req: Request, res: Response, next: NextFunction): Promise<void> {
  const host = exactHost(req.headers.host);
  if (!host) return deny(res);
  try {
    const binding = await appBindingForHost(host);
    // The legacy generic parser recognizes any *.sites.* suffix. Only our real suffix may name a generated site.
    if (!binding?.appHost && /^[^.]+[.]sites[.]/.test(host) && !generatedName(host)) return deny(res);
    if (!binding || !binding.appHost && binding.mode === 'website') return next();
    const path = req.path.replace(/\/+$/, '') || '/';
    const available = binding.ready && binding.certificate && binding.hostname && binding.appId;
    if (binding.appHost) {
      if (!available || binding.hostname !== host || !canonicalOrigin(req, host)) return deny(res);
      return await appDocument(req, res, binding, path);
    }

    if (MEMBER_API.test(path)) return deny(res);
    if (!await isProtected(binding, path)) return next();
    if (!['GET', 'HEAD'].includes(req.method)) return deny(res, 405);
    const destination = available && binding.hostname && canonicalOrigin(req, binding.hostname);
    if (!destination || binding.hostname === host) return deny(res, 503);
    privateResponse(res);
    if (readMemberToken(req.headers.cookie)) res.append('Set-Cookie', buildClearMemberCookie(req.headers.host));
    res.redirect(302, destination + (APP_PAGES.has(path) || configuredApplication(binding, path) ? path : '/member-home'));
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
    res.status(binding.certificate ? 200 : 404).end();
  } catch {
    deny(res, 503);
  }
}
