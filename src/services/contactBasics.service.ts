import { getDb } from '../lib/db';
import type { Project } from '../types';
import {
  ContactBasicsFacts,
  BusinessLocation,
  locationFromBusinessData,
  locationFromIdentity,
  locationFromPageSchema,
} from '../utils/contactBasics';

/**
 * The business details a contact-basics page is built from, read only when the
 * website's switch is on or the platform-wide business-schema switch is on. Source order, most trusted first:
 *   1. the organization's locations (`public.locations.business_data`, the
 *      Google profile copy), this website's own and the org's unassigned ones;
 *   2. the website's own business facts (`project_identity.business`);
 *   3. an address and phone the page's own schema already states.
 */
export async function loadContactBasicsFacts(project: Project, pageSchema: unknown): Promise<ContactBasicsFacts> {
  const db = getDb();
  const rows: Array<{ business_data: unknown }> = project.organization_id
    ? await db('public.locations')
        .where({ organization_id: project.organization_id })
        .where((q) => q.where('website_project_id', project.id).orWhereNull('website_project_id'))
        .orderBy([{ column: 'is_primary', order: 'desc' }, { column: 'id', order: 'asc' }])
        .select('business_data')
    : [];
  const parsed = rows.map((r) => locationFromBusinessData(r.business_data)).filter((l): l is BusinessLocation => !!l);
  let locations = parsed.filter((l) => !!(l.street || l.phone));

  const identity = (project.project_identity as { business?: unknown } | null | undefined)?.business;
  if (!locations.length) {
    const fromIdentity = locationFromIdentity(identity);
    if (fromIdentity && (fromIdentity.street || fromIdentity.phone)) locations = [fromIdentity];
  }
  if (!locations.length) {
    const fromPage = locationFromPageSchema(pageSchema);
    if (fromPage) locations = [fromPage];
  }

  const contact = await db('pages')
    .where({ project_id: project.id, status: 'published' })
    .whereRaw(`path ~* '^/contact'`)
    .orderByRaw('length(path) asc')
    .first('path');

  // The organization's own name is the last fallback, for a site whose
  // business facts were never filled in (read only when nothing else names it).
  let businessName = locationFromIdentity(identity)?.name ?? locations.find((l) => l.name)?.name ?? parsed.find((l) => l.name)?.name ?? null;
  if (!businessName && project.organization_id) {
    const org = await db('public.organizations').where({ id: project.organization_id }).first('name');
    businessName = (typeof org?.name === 'string' && org.name.trim()) || null;
  }

  return {
    businessName,
    category: parsed.find((l) => l.category)?.category ?? locationFromIdentity(identity)?.category ?? null,
    locations,
    contactPath: contact?.path ?? null,
  };
}
