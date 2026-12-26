import { Request, Response } from 'express';
import {
  getProjectByHostname,
  getProjectByCustomDomain,
  getArchivedProjectByHostname,
  getArchivedProjectByCustomDomain,
  getProjectByPendingDomain,
  getDomainRedirectTarget,
} from '../services/project.service';
import { getPageToRender, hasPublishedPages, getArtifactPageByPrefix, isArtifactPath } from '../services/page.service';
import { fetchArtifactIndexHtml, fetchArtifactAsset } from '../services/artifact.service';
import { getSinglePostData, getPickedLayoutSections } from '../services/singlepost.service';
import { pickSingleSections } from '../utils/singlePostLayout';
import { buildSitemapXml, buildRobotsTxt, primaryPublicHost } from '../services/sitemap.service';
import { siteNotFoundPage } from '../templates/site-not-found';
import { siteNotReadyPage } from '../templates/site-not-ready';
import { siteArchivedPage } from '../templates/site-archived';
import { isSiteLive, NOT_LIVE_ROBOTS_HEADER } from '../services/site-visibility.service';
import { pageNotFoundPage } from '../templates/page-not-found';
import { recordPageMiss } from '../services/page-miss.service';
import { memberForbiddenPage } from '../templates/member-forbidden';
import { successPage } from '../templates/success-page';
import { thankYouPage } from '../templates/thank-you-section';
import { renderPage, normalizeSections, injectSeoMeta, serializeJsonLd } from '../utils/renderer';
import { applyContactBasics, applyBusinessSchema, isBusinessSchemaEnabled } from '../utils/contactBasics';
import { loadContactBasicsFacts } from '../services/contactBasics.service';
import { resolvePostBlocks } from '../services/postblock.service';
import { resolveGenerationRender, resolveGenerationSinglePost, generationPublishedReadinessMarker, generationPostReadinessMarker } from '../services/generation-render.service';
import { GENERATION_READY_HEADER } from '../utils/generation-readiness';
import { resolveMenus } from '../services/menu.service';
import { resolveReviewBlocks } from '../services/review.service';
import { resolveFormBlocks } from '../services/form.service';
import { resolveBookingBlockAudience } from '../services/booking-block.service';
import { resolveShopBlocks } from '../services/shopblock.service';
import { resolveRedirect as resolveRedirectForProject } from '../services/redirect.service';
import { guardianKind, protectGuardianRender, type GuardianRender } from './guardian';
import { resolveMemberGate, resolvePostGate, forceNoindex, getMemberForSession, hashSessionToken } from '../services/member-access.service';
import { readMemberToken, buildSignInRedirect } from '../middleware/memberSession';
import { ensureLessonHook, isCoursesEnabled, withLessonHook } from '../services/lesson-hook.service';
import { withCommunityDefaultStyle } from '../utils/community-default-style';
import { withCoursesDefaultStyle } from '../utils/courses-default-style';
import { withMembersDefaultStyle } from '../utils/members-default-style';
import { guardianImports, withMemberFrame, withMemberScript } from '../utils/member-script';
import { withModuleLook } from '../utils/module-look';
import { withFeaturePageStyle } from '../utils/feature-page-style';
import { markManagedReviewSection, withReviewDefaultStyle } from '../utils/review-default-style';
import { renderPostBlockHtml } from '../utils/shortcodes';
import { processTailwindCSS } from '../utils/tailwind';
import { localizeVersionedImports } from '../utils/versionedImports';
import { getApiBaseUrl } from '../lib/apiBaseUrl';
import type { GateDecision, Project, Page, SeoData, Section } from '../types';
import { getDb } from '../lib/db';
import { prepareSiteCache, runInCacheScope } from '../lib/cacheVersion';

function getBusinessName(project: Project): string | undefined {
  if (project.step_gbp_scrape && typeof project.step_gbp_scrape === 'object') {
    return (project.step_gbp_scrape as { name?: string }).name;
  }
  return undefined;
}

/**
 * Merge code snippets: project snippets override template snippets by name+location
 */
function mergeCodeSnippets(templateSnippets: any[], projectSnippets: any[]): any[] {
  const result = [...templateSnippets];

  for (const projectSnippet of projectSnippets) {
    const existingIndex = result.findIndex(
      (s) => s.name === projectSnippet.name && s.location === projectSnippet.location
    );

    if (existingIndex >= 0) {
      result[existingIndex] = projectSnippet; // Override
    } else {
      result.push(projectSnippet); // Append
    }
  }

  return result;
}

/**
 * Browser cache lifetime for the old-domain → new-domain 301. A 301 with no
 * Cache-Control can be cached by a browser indefinitely; if the owner later
 * switches back, that browser would bounce new → old → new forever. One day
 * keeps the permanent-redirect signal for search engines while bounding that.
 */
const DOMAIN_SWITCH_REDIRECT_MAX_AGE_SECONDS = 86400;

const RYBBIT_API_URL = process.env.RYBBIT_API_URL || 'https://analytics.getalloro.com';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildIntegrationScript(platform: string, metadata: Record<string, any>): string | null {
  if (platform === 'rybbit' && metadata.siteId) {
    return `<script src="${RYBBIT_API_URL}/api/script.js" async data-site-id="${metadata.siteId}"></script>`;
  }
  if (platform === 'clarity' && metadata.projectId) {
    const pid = metadata.projectId;
    return `<script type="text/javascript">(function(c,l,a,r,i,t,y){c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};t=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i;y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);})(window, document, "clarity", "script", "${pid}");</script>`;
  }
  return null;
}

function hasExistingIntegrationScript(html: string, platform: string, metadata: Record<string, any>): boolean {
  if (platform === 'rybbit' && metadata.siteId) {
    const escaped = escapeRegExp(String(metadata.siteId));
    return new RegExp(`data-site-id=["']?${escaped}["'\\s>]`, 'i').test(html);
  }
  if (platform === 'clarity' && metadata.projectId) {
    const escaped = escapeRegExp(String(metadata.projectId));
    return (
      new RegExp(`clarity\\.ms/tag/["']?${escaped}["'\\s<]`, 'i').test(html) ||
      new RegExp(`["']clarity["']\\s*,\\s*["']script["']\\s*,\\s*["']${escaped}["']`, 'i').test(html)
    );
  }
  return false;
}

function injectBeforeHeadClose(html: string, scripts: string): string {
  if (!scripts) return html;
  if (!/<\/head>/i.test(html)) {
    console.warn('[site] Integration scripts were available, but the HTML has no closing </head>');
    return html;
  }
  return html.replace(/<\/head>/i, `${scripts}\n</head>`);
}

async function getIntegrationScripts(projectId: string, html: string): Promise<string> {
  if (process.env.INTEGRATIONS_SCRIPT_INJECTION === 'false') {
    console.warn('[site] Integration script injection disabled by INTEGRATIONS_SCRIPT_INJECTION=false');
    return '';
  }

  try {
    const db = getDb();
    const rows = await db('website_builder.website_integrations')
      .select('platform', 'metadata')
      .where({ project_id: projectId, status: 'active' })
      .whereIn('type', ['script_injection', 'hybrid']);

    const scripts: string[] = [];
    for (const row of rows) {
      const meta = typeof row.metadata === 'string' ? JSON.parse(row.metadata) : row.metadata;
      if (hasExistingIntegrationScript(html, row.platform, meta)) continue;
      const script = buildIntegrationScript(row.platform, meta);
      if (script) scripts.push(script);
    }
    return scripts.join('\n');
  } catch (err) {
    console.warn('[site] Failed to load integration scripts, falling back to header_footer_code:', err);
    return '';
  }
}

export async function assembleHtml(project: Project, page: Page, servingHost: string, isPublicPage = false, categoryFilters?: URLSearchParams, onCanonicalDomain = false): Promise<string> {
  return assembleResolvedHtml(await resolveGenerationRender(project, page), page, servingHost, isPublicPage, categoryFilters, undefined, onCanonicalDomain);
}

/** Shared assembly after the caller has resolved a validated canonical or private candidate revision. */
export async function assembleResolvedHtml(project: Project, page: Pick<Page, 'id' | 'path' | 'sections' | 'status' | 'seo_data'>, servingHost: string, isPublicPage = false, categoryFilters?: URLSearchParams, guardian?: GuardianRender, onCanonicalDomain = false): Promise<string> {
  const db = getDb();

  // Fetch template snippets (if project has template)
  const templateSnippets = !guardian && project.template_id
    ? await db('header_footer_code')
        .where({ template_id: project.template_id, is_enabled: true })
        .orderBy('order_index', 'asc')
    : [];

  // Fetch project snippets
  const projectSnippets = guardian ? [] : await db('header_footer_code')
    .where({ project_id: project.id, is_enabled: true })
    .orderBy('order_index', 'asc');

  // Merge: project overrides template by name+location
  const mergedSnippets = mergeCodeSnippets(templateSnippets, projectSnippets);

  const sections = normalizeSections(page.sections);
  const review = isPublicPage ? markManagedReviewSection(page.path, sections) : undefined;
  let html = renderPage(
    project.wrapper || '{{slot}}',
    guardian ? '' : project.header || '',
    guardian ? '' : project.footer || '',
    review?.sections ?? sections,
    mergedSnippets,
    page.id,
    project.id,
    getApiBaseUrl(),
    guardian
  );

  // Resolve {{ start_shop_block }} … {{ end_shop_block }} (live Store products)
  html = await resolveShopBlocks(html, project.id, page.path);

  // Resolve {{ post_block }} shortcodes (runtime post rendering)
  html = await resolvePostBlocks(html, project.template_id, project, { categoryFilters });

  // Resolve {{ review_block }} shortcodes (runtime review rendering)
  html = await resolveReviewBlocks(html, project.id, project.template_id || undefined);

  // Resolve {{ menu id='slug' }} shortcodes
  html = await resolveMenus(html, project, project.template_id || undefined);

  // Resolve {{ form_block id='uuid' }} shortcodes (published form markup)
  const publicPath = isPublicPage && onCanonicalDomain && page.status === 'published' ? page.path : undefined;
  html = await resolveFormBlocks(html, project.id, publicPath);
  html = await resolveBookingBlockAudience(html, project);

  // Inject page-level SEO meta tags (replaces or adds to wrapper).
  // The serving context makes canonical/og:url self-derived and always
  // present, even when seo_data is null or carries junk values.
  const seoData = page.seo_data as SeoData | null;
  html = injectSeoMeta(html, seoData, { host: servingHost, path: page.path });

  // Contact basics: LocalBusiness data on the home page and a call / contact
  // bar, only while the website's own switch is on (absent column = off).
  // An optional extra: any error here leaves the page exactly as it was.
  // Never on a restricted private page, which carries no public extras.
  try {
    if (guardian) {
      // Nothing to add.
    } else if (project.contact_basics_enabled === true) {
      const facts = await loadContactBasicsFacts(project, seoData?.schema_json);
      html = applyContactBasics(html, facts, { path: page.path, schemaJson: seoData?.schema_json }, servingHost, serializeJsonLd);
    } else if (page.path === '/' && isBusinessSchemaEnabled()) {
      // Business schema only, on every site: read by search engines, never shown
      // to a visitor, so it needs no owner's okay. Off unless the env says "true".
      const facts = await loadContactBasicsFacts(project, seoData?.schema_json);
      html = applyBusinessSchema(html, facts, { path: page.path, schemaJson: seoData?.schema_json }, servingHost, serializeJsonLd);
    }
  } catch (error) {
    console.error('[contact-basics] skipped for this page:', error);
  }

  // Inject integration-managed tracking scripts (Rybbit, Clarity)
  const integrationScripts = guardian ? '' : await getIntegrationScripts(project.id, html);
  html = injectBeforeHeadClose(html, integrationScripts);

  // Tailwind CSS: compile for published, Play CDN for drafts
  html = await processTailwindCSS(html, page.status === 'draft');

  // Versioned app imports (stylesheets, scripts) are served from this origin
  if (!guardian) html = localizeVersionedImports(html, getApiBaseUrl());

  return review ? withReviewDefaultStyle(html, review, project.primary_color) : html;
}

/**
 * Assemble HTML for an artifact page (uploaded React app build).
 *
 * Fetches the app's index.html from S3, then injects:
 * - Site header after <body>
 * - Site footer before </body>
 * - SEO meta tags into <head>
 * - Code snippets at their standard injection points
 *
 * Does NOT run Tailwind compilation or inject the form handler script —
 * the React app handles its own CSS and forms.
 */
async function assembleArtifactHtml(project: Project, page: Page, servingHost: string): Promise<string> {
  if (!page.artifact_s3_prefix) {
    throw new Error(`Artifact page ${page.id} has no S3 prefix`);
  }

  const db = getDb();

  // Serve the React app's index.html as-is — no wrapper, header, or footer.
  // Only inject SEO meta tags and code snippets into the existing HTML structure.
  let html = await fetchArtifactIndexHtml(page.artifact_s3_prefix);
  html = await resolveBookingBlockAudience(html, project);

  // Inject SEO meta tags (canonical/og:url self-derived from serving context)
  const seoData = page.seo_data as SeoData | null;
  html = injectSeoMeta(html, seoData, { host: servingHost, path: page.path });

  // Inject code snippets (tracking scripts, analytics, etc.)
  const templateSnippets = project.template_id
    ? await db('header_footer_code')
        .where({ template_id: project.template_id, is_enabled: true })
        .orderBy('order_index', 'asc')
    : [];

  const projectSnippets = await db('header_footer_code')
    .where({ project_id: project.id, is_enabled: true })
    .orderBy('order_index', 'asc');

  const mergedSnippets = mergeCodeSnippets(templateSnippets, projectSnippets);

  if (mergedSnippets.length > 0) {
    const targeted = mergedSnippets.filter((s) => {
      if (!s.page_ids || s.page_ids.length === 0) return true;
      return s.page_ids.includes(page.id);
    });

    const byLocation: Record<string, any[]> = {
      head_start: targeted.filter((s) => s.location === 'head_start').sort((a: any, b: any) => a.order_index - b.order_index),
      head_end: targeted.filter((s) => s.location === 'head_end').sort((a: any, b: any) => a.order_index - b.order_index),
      body_start: targeted.filter((s) => s.location === 'body_start').sort((a: any, b: any) => a.order_index - b.order_index),
      body_end: targeted.filter((s) => s.location === 'body_end').sort((a: any, b: any) => a.order_index - b.order_index),
    };

    if (byLocation.head_start.length > 0) {
      const code = byLocation.head_start.map((s) => s.code).join('\n');
      html = html.replace(/<head>/i, (m) => `${m}\n${code}`);
    }
    if (byLocation.head_end.length > 0) {
      const code = byLocation.head_end.map((s) => s.code).join('\n');
      html = html.replace(/<\/head>/i, (m) => `${code}\n${m}`);
    }
    if (byLocation.body_start.length > 0) {
      const code = byLocation.body_start.map((s) => s.code).join('\n');
      html = html.replace(/<body([^>]*)>/i, (m) => `${m}\n${code}`);
    }
    if (byLocation.body_end.length > 0) {
      const code = byLocation.body_end.map((s) => s.code).join('\n');
      html = html.replace(/<\/body>/i, (m) => `${code}\n${m}`);
    }
  }

  // Inject integration-managed tracking scripts after legacy snippets so duplicates can be skipped.
  const integrationScripts = await getIntegrationScripts(project.id, html);
  html = injectBeforeHeadClose(html, integrationScripts);

  // Versioned app imports (stylesheets, scripts) are served from this origin
  html = localizeVersionedImports(html, getApiBaseUrl());

  return html;
}

/**
 * Default single post template if none is defined on the post type.
 */
const DEFAULT_SINGLE_TEMPLATE = [
  {
    name: 'single-post',
    content: `<article style="max-width: 800px; margin: 0 auto; padding: 40px 20px;">
  <h1 style="font-size: 2rem; margin-bottom: 16px;">{{post.title}}</h1>
  <p style="color: #6b7280; font-size: 14px; margin-bottom: 24px;">{{post.published_at}}</p>
  <img src="{{post.featured_image}}" alt="{{post.title}}" style="width: 100%; max-height: 400px; object-fit: cover; border-radius: 12px; margin-bottom: 24px;" />
  <div style="line-height: 1.7;">{{post.content}}</div>
</article>`,
  },
];

function formatDateStr(dateStr: string | Date | null): string {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
}

/**
 * Assemble HTML for a single post page using the post type's single_template.
 */
export async function assembleSinglePostHtml(
  project: Project,
  postType: any,
  post: any,
  servingHost: string,
  privateRunId?: string,
  categoryFilters?: URLSearchParams,
  guardian?: GuardianRender,
): Promise<string> {
  const generated = await resolveGenerationSinglePost(project, postType.id, privateRunId);
  // A generated run's own layout wins; otherwise the site's picked page layout, then the
  // post type's Default, then the built-in layout (plans/10162026-single-post-layouts, Slice 2).
  const sections = generated.sections
    ?? pickSingleSections(await getPickedLayoutSections(project, postType.slug), postType.single_template).sections
    ?? DEFAULT_SINGLE_TEMPLATE;
  return assembleResolvedSinglePostHtml(generated.project, postType, post, servingHost, sections, categoryFilters, guardian);
}

type SinglePostData = NonNullable<Awaited<ReturnType<typeof getSinglePostData>>>;

/** Candidate callers supply an exact saved layout; only the canonical wrapper above may choose a legacy default. */
export async function assembleResolvedSinglePostHtml(
  project: Project, postType: SinglePostData['postType'], post: SinglePostData['post'],
  servingHost: string, sections: Section[], categoryFilters?: URLSearchParams,
  guardian?: GuardianRender,
): Promise<string> {
  const db = getDb();

  const templateSnippets = !guardian && project.template_id
    ? await db('header_footer_code')
        .where({ template_id: project.template_id, is_enabled: true })
        .orderBy('order_index', 'asc')
    : [];

  const projectSnippets = guardian ? [] : await db('header_footer_code')
    .where({ project_id: project.id, is_enabled: true })
    .orderBy('order_index', 'asc');

  const mergedSnippets = mergeCodeSnippets(templateSnippets, projectSnippets);

  // Parse custom_fields
  let customFields: Record<string, unknown> = {};
  if (typeof post.custom_fields === 'string') {
    try { customFields = JSON.parse(post.custom_fields); } catch { customFields = {}; }
  } else if (post.custom_fields) {
    customFields = post.custom_fields;
  }

  // Replace {{post.*}} tokens in each section's content
  const postData = {
    id: post.id || '',
    title: post.title || '',
    slug: post.slug || '',
    url: `/${postType.slug}/${post.slug}`,
    content: post.content || '',
    excerpt: post.excerpt || '',
    featured_image: post.featured_image || '',
    custom_fields: customFields,
    categories: post.categories || '',
    tags: post.tags || '',
    created_at: formatDateStr(post.created_at),
    updated_at: formatDateStr(post.updated_at),
    published_at: formatDateStr(post.published_at),
  };

  const resolvedSections = sections.map((s: any) => ({
    name: s.name,
    content: renderPostBlockHtml(s.content, postData),
  }));

  let html = renderPage(
    project.wrapper || '{{slot}}',
    guardian ? '' : project.header || '',
    guardian ? '' : project.footer || '',
    resolvedSections,
    mergedSnippets,
    undefined,
    project.id,
    getApiBaseUrl(),
    guardian
  );

  // Single post pages may also show live Store products
  html = await resolveShopBlocks(html, project.id);

  // Single post pages may also contain post block shortcodes
  html = await resolvePostBlocks(html, project.template_id, project, { categoryFilters });

  // Resolve {{ review_block }} shortcodes
  html = await resolveReviewBlocks(html, project.id, project.template_id || undefined);

  // Resolve {{ menu id='slug' }} shortcodes
  html = await resolveMenus(html, project, project.template_id || undefined);

  // Resolve {{ form_block id='uuid' }} shortcodes (published form markup)
  html = await resolveFormBlocks(html, project.id);
  html = await resolveBookingBlockAudience(html, project);

  // Inject post-level SEO meta tags (canonical/og:url self-derived)
  const postSeoData = post.seo_data as SeoData | null;
  html = injectSeoMeta(html, postSeoData, {
    host: servingHost,
    path: `/${postType.slug}/${post.slug}`,
  });

  // Inject integration-managed tracking scripts (Rybbit, Clarity)
  const integrationScripts = guardian ? '' : await getIntegrationScripts(project.id, html);
  html = injectBeforeHeadClose(html, integrationScripts);

  // Tailwind CSS: single post pages are always published content
  html = await processTailwindCSS(html, false);

  // Versioned app imports (stylesheets, scripts) are served from this origin
  if (!guardian) html = localizeVersionedImports(html, getApiBaseUrl());

  return html;
}

function isAccountUtility(req: Request): boolean {
  return /^\/member-(?:billing|join\/[^/]+)\/?$/.test(req.path)
    || (req.path === '/member-login' && req.query.dashboard === '1');
}

/**
 * Members-only gate for one resolved target (a page, an artifact asset, a post under a
 * members-only path). Returns 'open' for a public path, 'allow' for a signed-in member
 * who may see it, and 'handled' when the response (404, sign-in redirect, 403) was sent.
 * A site with no members-only paths gets 'open' without a cookie read.
 */
async function enforceMemberGate(
  req: Request, res: Response, project: Project, pagePath: string, businessName: string | undefined
): Promise<'open' | 'allow' | 'handled'> {
  let decision: GateDecision;
  try {
    const read = () => readMemberToken(req.headers.cookie);
    const gate = await resolveMemberGate(project, pagePath, read);
    decision = gate.decision;
    if (decision === 'allow' && gate.guardianRestricted) {
      markMemberOnly(res);
      const kind = await guardianKind(req);
      if (!kind) decision = 'forbidden';
      else res.locals.guardian = protectGuardianRender(res, kind);
    }
    // Account utilities may exist without a page rule. Never expose their adult tools to a guardian session.
    if (decision === 'open' && project.members_enabled && isAccountUtility(req)) {
      const token = read();
      if (token && (await getMemberForSession(project.id, hashSessionToken(token)))?.guardianRestricted) decision = 'forbidden';
    }
  } catch (err) {
    markMemberOnly(res);
    throw err;
  }
  if (decision === 'open') return decision;
  markMemberOnly(res);
  if (decision === 'allow') return decision;

  if (decision === 'not-found') {
    res.status(404).type('html').send(pageNotFoundPage(businessName));
    return 'handled';
  }

  if (decision === 'sign-in') {
    res.redirect(302, buildSignInRedirect(pagePath, req.originalUrl.slice(req.path.length)));
    return 'handled';
  }
  res.status(403).type('html').send(memberForbiddenPage(businessName));
  return 'handled';
}

/** Headers for protected content and refusals: never cached, never shared, never indexed. */
function markMemberOnly(res: Response): void {
  res.set('Cache-Control', 'private, no-store').set('X-Robots-Tag', 'noindex, nofollow').vary('Cookie');
}

/**
 * Members-only gate for one post address, asked BEFORE the shared single post cache is
 * touched. 'open' for a post anyone may read, 'allow' for a signed-in member who may see
 * a members-only post, and 'handled' when the response (404, sign-in redirect, 403) was
 * sent. Every refusal is private, never stored and never indexed, and carries no post content.
 */
async function enforcePostGate(
  req: Request, res: Response, project: Project, typeSlug: string, postSlug: string, pagePath: string, businessName: string | undefined
): Promise<{ outcome: 'open' | 'allow' | 'handled'; gatedPostIds: string[] }> {
  const gate = await resolvePostGate(project, typeSlug, postSlug, () => readMemberToken(req.headers.cookie))
    .catch(error => { markMemberOnly(res); throw error; });
  const { gatedPostIds } = gate;
  let decision = gate.decision;
  if (gate.guardianRestricted || res.locals.guardian) {
    markMemberOnly(res);
    const kind = decision === 'allow' && gate.guardianRestricted && project.courses_enabled &&
      pagePath === '/' + typeSlug + '/' + postSlug && await guardianKind(req);
    if (kind !== 'lesson' || !gate.access) decision = 'forbidden';
    else {
      res.locals.guardian = protectGuardianRender(res, kind);
      res.locals.guardianPostId = gate.access.postId;
    }
  }
  if (decision === 'open' || decision === 'allow') return { outcome: decision, gatedPostIds };

  markMemberOnly(res);
  if (decision === 'not-found') {
    res.status(404).type('html').send(pageNotFoundPage(businessName));
  } else if (decision === 'sign-in') {
    res.redirect(302, buildSignInRedirect(pagePath, req.originalUrl.slice(req.path.length)));
  } else {
    res.status(403).type('html').send(memberForbiddenPage(businessName));
  }
  return { outcome: 'handled', gatedPostIds };
}

/**
 * Every site request runs in its own cache scope: the site's cache version is read once,
 * after the host resolves, and every cached block of this render uses it.
 */
export function siteRoute(req: Request, res: Response): Promise<void> {
  return runInCacheScope(() => renderSiteRequest(req, res));
}

async function renderSiteRequest(req: Request, res: Response): Promise<void> {
  const hostname = res.locals.hostname as string | undefined;
  const customDomain = res.locals.customDomain as string | undefined;
  const pagePath = req.path === '/' ? '/' : req.path;
  const categoryFilters = new URLSearchParams(req.originalUrl.split('?').slice(1).join('?'));
  const isMembershipUtility = /^\/member-(?:billing|join\/[a-z0-9]+(?:-[a-z0-9]+)*)\/?$/.test(pagePath);
  if (isMembershipUtility) markMemberOnly(res);

  let project = hostname
    ? await getProjectByHostname(hostname)
    : customDomain
      ? await getProjectByCustomDomain(customDomain)
      : null;

  // Domain switch fallbacks — only reached when the verified lookup above
  // missed, so a verified domain always resolves exactly as before.
  // Host resolution is a DB query per request (nothing caches it by hostname),
  // so a host becomes servable/redirecting the moment its row changes.
  let servingPendingDomain = false;
  let servingRedirectDomain = false;
  if (!project && customDomain) {
    const pending = await getProjectByPendingDomain(customDomain);
    if (pending) {
      // Serve the live site on the new domain before promotion. Canonical tags,
      // sitemap and robots stay on the current verified host until promotion.
      project = pending;
      servingPendingDomain = true;
    } else {
      const target = await getDomainRedirectTarget(customDomain);
      if (target) {
        const targetHost = primaryPublicHost(target);
        // targetHost comes from the project's current verified domain, which a
        // redirect row can never equal (the verified lookup would have matched);
        // the guard keeps that a hard no-loop guarantee.
        if (targetHost !== customDomain) {
          project = target;
          servingRedirectDomain = true;
        }
      }
    }
  }

  if (!project) {
    // A host that WAS a site gets an explicit 410 Gone (deindex signal),
    // never the soft "not found" — archived projects used to keep serving
    // full duplicate sites because nothing checked archived_at.
    const archived = hostname
      ? await getArchivedProjectByHostname(hostname)
      : customDomain
        ? await getArchivedProjectByCustomDomain(customDomain)
        : null;
    if (archived) {
      res.status(410).type('html').send(siteArchivedPage(hostname || customDomain || 'unknown'));
      return;
    }

    res.status(404).type('html').send(siteNotFoundPage(hostname || customDomain || 'unknown'));
    return;
  }

  // A site that is not live (no verified custom domain) is hidden from search engines on
  // every response, and every HTML page also carries the robots meta tag
  // (services/site-visibility.service.ts). A live site is untouched.
  const siteLive = isSiteLive(project);
  if (!siteLive) res.set('X-Robots-Tag', NOT_LIVE_ROBOTS_HEADER);

  // ?nocache=1 refreshes this whole site: its cache version goes up, so every page reads
  // new keys (at most once per 10 s per site; plans/12182026-no-ticket-render-hang-nocache-plan.md).
  // Only after the host resolved: an unknown host flushes nothing.
  const flush = await prepareSiteCache(project.id, project.template_id, req.query.nocache === '1');
  if (flush === 'flushed' || flush === 'recent') res.set('X-Alloro-Cache', flush);

  const businessName = getBusinessName(project);
  const servingHost = primaryPublicHost(project);
  // A retained private path remains protected even without a current page. Resolve once,
  // before any redirect, missing-page response, content read or artifact fetch can escape.
  const pageGate = await enforceMemberGate(req, res, project, pagePath, businessName);
  if (pageGate === 'handled') return;
  const application = project.member_camp_layout?.guardianApplication;
  if (pageGate === 'open' && project.members_enabled && project.member_base_camp_enabled &&
    application?.enabled === true && application.path === pagePath) {
    markMemberOnly(res);
    res.locals.guardian = protectGuardianRender(res, 'application');
  }
  const guardian = res.locals.guardian as GuardianRender | undefined;
  const isPrivatePage = pageGate === 'allow' || isMembershipUtility || !!guardian;
  // Presentation only. A noindex page or a private widget alone is insufficient.
  // Decorate the response after authorization, outside shared HTML caches and previews.
  const deliver = (html: string, isPrivate: boolean, allowed = pageGate === 'allow') => {
    const output = isPrivate || !siteLive ? forceNoindex(html) : html;
    return allowed && project.members_enabled && (project.member_base_camp_enabled || res.locals.guardian)
      ? withMemberFrame(output)
      : output;
  };

  if (servingRedirectDomain) {
    if (!isPrivatePage) res.set('Cache-Control', `public, max-age=${DOMAIN_SWITCH_REDIRECT_MAX_AGE_SECONDS}`);
    res.redirect(301, `https://${servingHost}${req.originalUrl}`);
    return;
  }

  // Host unification: a custom-domain site answers on BOTH its bare domain and
  // its www variant with 200, so Google sees duplicate www/non-www copies.
  // Redirect every custom-domain request onto the one canonical host
  // (primaryPublicHost — www for sites that have a www alt). Only custom
  // domains are considered: generated *.sites.getalloro.com hostnames set
  // res.locals.hostname (not customDomain), so they never redirect. servingHost
  // is derived from the project's own domain fields, so it is always a host we
  // serve, and the `!==` guard makes this a no-op on the canonical host itself
  // (no loop). Runs before robots/sitemap so those unify onto the same host too.
  // A pending domain is exempt: it must serve the site itself, not bounce to
  // the current host, until promotion makes it the serving host.
  if (customDomain && !servingPendingDomain && customDomain !== servingHost) {
    res.redirect(301, `https://${servingHost}${req.originalUrl}`);
    return;
  }

  // Trailing-slash unification: pages match by exact path, so /about/ 404s while a
  // post such as /services/x/ renders a duplicate of /services/x. Send every non-root
  // path ending in "/" to its no-slash form with a 301, keeping the query string.
  // Leading slashes collapse to one so "//other.host/" can never become an off-site
  // redirect. Artifact apps are exempt: a React build can rely on the slash for
  // relative asset URLs. Runs before the redirect table, which strips slashes itself.
  if (pagePath.length > 1 && pagePath.endsWith('/') && !(await isArtifactPath(project.id, pagePath))) {
    const target = '/' + pagePath.replace(/^\/+/, '').replace(/\/+$/, '');
    const query = req.originalUrl.slice(req.path.length);
    res.redirect(301, `${target}${query}`);
    return;
  }

  // robots.txt / sitemap.xml — previously these fell through the unknown-path
  // fallback and served homepage HTML. Resolved before everything else so a
  // redirect row or page can never shadow them.
  if (pagePath === '/robots.txt') {
    res.type('text/plain').send(await buildRobotsTxt(project));
    return;
  }
  if (pagePath === '/sitemap.xml') {
    try {
      res.type('application/xml').send(await buildSitemapXml(project));
    } catch (err) {
      markMemberOnly(res);
      throw err;
    }
    return;
  }

  // Gate: render only if published pages exist. Project status is not checked —
  // generation is tracked at the page level via generation_status.
  const hasPages = await hasPublishedPages(project.id);
  if (!hasPages) {
    res.status(404).type('html').send(siteNotReadyPage(businessName));
    return;
  }

  // Check for redirects before page lookup
  const redirect = guardian ? null : await resolveRedirectForProject(project.id, pagePath);
  if (redirect) {
    res.redirect(redirect.type, redirect.to_path);
    return;
  }

  // Get the page content
  const page = await getPageToRender(project.id, pagePath);
  // Apply only to delivered HTML. The assembly helpers also serve editor previews.
  const addMemberScript = (html: string) => {
    const api = getApiBaseUrl();
    const application = res.locals.guardian?.kind === 'application';
    const content = res.locals.guardian ? guardianImports(html, api, application) : html;
    return application ? content : withMemberScript(content, project.members_enabled, api);
  };

  // An approval for an index or specific detail must never authorize a different page, artifact or redirect.
  if (guardian) {
    if (page?.page_type === 'artifact' || (guardian.kind === 'lesson' ? !!page : !page)) {
      res.status(403).type('html').send(memberForbiddenPage(businessName));
      return;
    }
    if (page && ['home', 'events', 'courses', 'forms'].includes(guardian.kind)) {
      const section = { name: 'guardian', content: '<main><section data-guardian-page="' + guardian.kind + '"></section></main>' };
      const html = renderPage(project.wrapper || '{{slot}}', '', '', [section], [], page.id, project.id, getApiBaseUrl(), guardian);
      res.type('html').send(deliver(addMemberScript(html), true));
      return;
    }
  }

  // Artifact page: serve the React app with header/footer/SEO injection
  if (page && page.page_type === 'artifact') {
    const html = addMemberScript(await assembleArtifactHtml(project, page, servingHost));
    res.type('html').send(deliver(html, isPrivatePage));
    return;
  }

  if (!page) {
    // Try artifact asset sub-request (e.g., /calculator/assets/index-abc.js)
    const artifactMatch = guardian ? null : await getArtifactPageByPrefix(project.id, pagePath);
    if (artifactMatch && artifactMatch.page.artifact_s3_prefix) {
      const asset = await fetchArtifactAsset(
        artifactMatch.page.artifact_s3_prefix,
        artifactMatch.subPath
      );
      if (asset) {
        res.type(asset.contentType);
        if (!isPrivatePage) res.set('Cache-Control', 'public, max-age=31536000, immutable');
        res.send(asset.buffer);
        return;
      }
    }

    // Try single post routing for 2-segment paths: /{type-slug}/{post-slug}
    const segments = pagePath.split('/').filter(Boolean);
    if (segments.length === 2 && project.template_id) {
      // Members-only post: decided before the shared `sp:` cache is read, and a
      // members-only post is never read from or written to that cache.
      const postGate = await enforcePostGate(req, res, project, segments[0], segments[1], pagePath, businessName);
      if (postGate.outcome === 'handled') return;
      const singlePost = await getSinglePostData(
        project.id,
        project.template_id,
        segments[0],
        segments[1],
        { skipCache: postGate.outcome === 'allow' }
      );
      // The gate matched by address. A cached entry that turns out to be a members-only
      // post (its address changed while the entry was live) is never served.
      if (singlePost && ((postGate.outcome === 'open' && postGate.gatedPostIds.includes(singlePost.post.id)) ||
        (res.locals.guardian && res.locals.guardianPostId !== singlePost.post.id))) {
        markMemberOnly(res);
        res.status(404).type('html').send(pageNotFoundPage(businessName));
        return;
      }
      if (singlePost) {
        const gate = isPrivatePage || postGate.outcome === 'allow' ? 'allow' : 'open';
        const readiness = await generationPostReadinessMarker(project, singlePost.postType.id, singlePost.post.id, pagePath);
        // The lesson hook (Mark as complete, attached files): only on a members-only post the post
        // gate let this member open, on a site with courses on. That response is private and no-store.
        const lessonHook = postGate.outcome === 'allow' && isCoursesEnabled(project);
        const rendered = await assembleSinglePostHtml(
          project,
          singlePost.postType,
          lessonHook ? withLessonHook(singlePost.post) : singlePost.post,
          servingHost, undefined, categoryFilters, res.locals.guardian
        );
        const html = addMemberScript(lessonHook ? withCoursesDefaultStyle(ensureLessonHook(rendered, singlePost.post.id)) : rendered);
        if (readiness) {
          if (readiness !== await generationPostReadinessMarker(project, singlePost.postType.id, singlePost.post.id, pagePath)) throw new Error('GENERATION_READINESS_CHANGED_DURING_RENDER');
          res.set(GENERATION_READY_HEADER, readiness).set('Cache-Control', 'no-store');
        }
        if (gate === 'allow') markMemberOnly(res);
        res.type('html').send(deliver(html, gate === 'allow', pageGate === 'allow' || postGate.outcome === 'allow'));
        return;
      }
    }

    // No page of the site's own at /success: draw the thank-you page inside the site's wrapper (its
    // header, menu and footer), never indexed. A site with no wrapper keeps the standalone page.
    if (pagePath === '/success') {
      if (!project.wrapper) {
        res.type('html').send(deliver(successPage(businessName, project.primary_color ?? undefined), false));
        return;
      }
      const html = await assembleResolvedHtml(project, thankYouPage(businessName), servingHost);
      res.type('html').send(forceNoindex(html));
      return;
    }

    // Unknown path → real 404. The old behavior rendered the HOMEPAGE with
    // HTTP 200 here (soft-404), which kept dead URLs alive in Google's index,
    // hid broken links from Search Console, and masked every legacy-URL
    // migration gap. Redirect rows (resolved above) remain the correct way
    // to keep old URLs working.
    // Count it (switched off unless PAGE_MISS_SENSOR_ENABLED=true; never changes this response).
    recordPageMiss(project.id, { path: req.originalUrl, userAgent: req.get('user-agent'), referer: req.get('referer') });
    res.status(404).type('html').send(pageNotFoundPage(businessName));
    return;
  }

  const readiness = await generationPublishedReadinessMarker(project, page);
  const assembled = guardian
    ? await assembleResolvedHtml(await resolveGenerationRender(project, page), page, servingHost, false, undefined, guardian)
    : await assembleHtml(project, page, servingHost, true, categoryFilters, !isPrivatePage && customDomain === servingHost);
  // The member home and courses pages carry courses hooks: give them the default course style.
  const withCourses = isCoursesEnabled(project) ? withCoursesDefaultStyle(assembled) : assembled;
  // The sign-in and application pages carry the members section: give them the default members style.
  // The member home carries the community hook while the site's Community switch is on: give it the
  // default community style. The page's own hook decides, so no switch column is read here.
  const withMembers = project.members_enabled === true ? withCommunityDefaultStyle(withMembersDefaultStyle(withCourses)) : withCourses;
  // On a Keystone site, the sections a feature switch publishes take the site's look (utils/module-look.ts).
  const html = addMemberScript(withFeaturePageStyle(withModuleLook(withMembers), getApiBaseUrl()));
  if (readiness) {
    if (readiness !== await generationPublishedReadinessMarker(project, page)) throw new Error('GENERATION_READINESS_CHANGED_DURING_RENDER');
    res.set(GENERATION_READY_HEADER, readiness).set('Cache-Control', 'no-store');
  }
  if (isPrivatePage) markMemberOnly(res);
  res.type('html').send(deliver(html, isPrivatePage));
}
