/** One read per request. Host claims and member routing are never cached with page HTML. */
import { getDb } from '../lib/db';
import { hostWithoutPort, isLocalHost } from '../middleware/memberSession';

export interface AppBinding {
  appHost: boolean;
  appId: string | null;
  organizationId: number;
  projectId: string;
  mode: 'app' | 'closed' | 'website' | null;
  generation: number | null;
  displayName: string;
  templateId: string | null;
  templateKey: string | null;
  templateVersion: number | null;
  sourceHost: string | null;
  coursesEnabled: boolean;
  hostname: string | null;
  settings: Record<string, unknown> | null;
  modules: { guided: boolean; builder: boolean; handoff: boolean };
  ready: boolean;
  certificate: boolean;
  guardianApplication: string | null;
  adultApplication: string | null;
}

export function exactHost(value: string | undefined): string | null {
  if (!value || !/^[a-z0-9.-]+(?::[0-9]{1,5})?$/i.test(value)) return null;
  const host = hostWithoutPort(value);
  if (host.length > 253 || host.split('.').some(part => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))) return null;
  return host;
}

export function generatedName(host: string): string | null {
  const suffix = process.env.ALLORO_WORKTREE_TEST_MODE === 'true' && isLocalHost(host)
    ? '.sites.localhost' : '.sites.getalloro.com';
  if (!host.endsWith(suffix)) return null;
  const name = host.slice(0, -suffix.length);
  return name && !name.includes('.') ? name : null;
}

/**
 * An unready, archived, or secondary app claim still owns its address. It must never
 * fall through to the website resolver. A retired source keeps its policy even if the
 * selected app is paused, has lost its domain or is otherwise unavailable.
 */
export async function appBindingForHost(host: string): Promise<AppBinding | null> {
  const { rows }: { rows: AppBinding[] } = await getDb().raw(`
    WITH requested AS (SELECT ?::text AS host, ?::text AS generated),
    websites AS (
      SELECT p.id FROM website_builder.projects p, requested q
      WHERE p.generated_hostname = q.generated OR q.host IN
        (p.custom_domain, p.custom_domain_alt, p.pending_custom_domain, p.pending_custom_domain_alt)
      UNION
      SELECT d.project_id FROM website_builder.project_domain_redirects d, requested q
      WHERE d.from_domain = q.host
    ),
    claims AS (
      SELECT true AS claimed, h.app_id, h.source_project_id, h.organization_id, h.canonical
      FROM website_builder.organization_app_hosts h, requested q WHERE h.hostname = q.host
      UNION ALL
      SELECT false, e.app_id, e.source_project_id, e.organization_id, true
      FROM website_builder.organization_app_entry e JOIN websites w ON w.id = e.source_project_id
    )
    SELECT c.claimed AS "appHost", c.app_id AS "appId", c.source_project_id AS "projectId",
      c.organization_id AS "organizationId", a.display_name AS "displayName", a.modules,
      a.template_key AS "templateKey", a.template_version AS "templateVersion",
      e.mode, e.generation, h.hostname, r.settings, p.template_id AS "templateId",
      p.courses_enabled AS "coursesEnabled",
      CASE WHEN p.domain_verified_at IS NOT NULL THEN p.custom_domain END AS "sourceHost",
      CASE WHEN p.member_camp_layout #>> '{guardianApplication,enabled}' = 'true'
        THEN p.member_camp_layout #>> '{guardianApplication,path}' END AS "guardianApplication",
      CASE WHEN p.member_camp_layout #>> '{guardianApplication,enabled}' = 'true'
        THEN p.member_camp_layout #>> '{guardianApplication,adultPath}' END AS "adultApplication",
      (c.canonical
        AND p.members_enabled AND p.archived_at IS NULL AND o.archived_at IS NULL
        AND h.verified_at IS NOT NULL AND NOT (c.claimed AND EXISTS(SELECT 1 FROM websites))
        AND a.status IN ('linked','active','paused')) AS certificate,
      (e.mode='app' AND e.app_id=a.id AND e.generation=a.generation
        AND a.status='active' AND r.revision IS NOT NULL AND h.tls_verified_at IS NOT NULL) AS ready
    FROM claims c JOIN website_builder.projects p ON p.id=c.source_project_id AND p.organization_id=c.organization_id
    JOIN public.organizations o ON o.id=c.organization_id
    LEFT JOIN website_builder.organization_apps a ON a.id=c.app_id AND a.source_project_id=p.id AND a.organization_id=o.id
    LEFT JOIN website_builder.organization_app_hosts h ON h.app_id=a.id AND h.canonical
    LEFT JOIN website_builder.organization_app_entry e ON e.source_project_id=p.id AND e.organization_id=o.id
    LEFT JOIN website_builder.organization_app_revisions r ON r.app_id=a.id AND r.revision=a.published_revision
  `, [host, generatedName(host)]);
  if (rows.length > 1) throw new Error('Ambiguous app hostname');
  return rows[0] ?? null;
}

/** Fixed, published form only. Never load a website wrapper into an app document. */
export async function applicationForm(projectId: string): Promise<string | null> {
  const row = await getDb()('website_builder.forms').where({ project_id: projectId, status: 'active', kind: 'membership_application' })
    .whereNotNull('published_version_id').orderBy('name').first('id');
  return row?.id ?? null;
}
