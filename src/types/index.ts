// Project status enum (simplified — 3 states)
export type ProjectStatus = 'CREATED' | 'IN_PROGRESS' | 'LIVE';

// Page content lifecycle status
export type PageStatus = 'draft' | 'published' | 'inactive';

// Page generation pipeline status
export type PageGenerationStatus = 'queued' | 'generating' | 'ready' | 'failed' | null;

// Section structure (JSONB array items)
export interface Section {
  name: string;
  content: string;
}

// SEO data stored on pages and posts
export interface SeoData {
  location_context?: string | null; // location_id or "organization"
  meta_title?: string | null;
  meta_description?: string | null;
  canonical_url?: string | null;
  robots?: string | null;
  og_title?: string | null;
  og_description?: string | null;
  og_image?: string | null;
  og_type?: string | null;
  max_image_preview?: string | null;
  schema_json?: Record<string, unknown>[] | null;
}

// Project model
export interface Project {
  id: string;
  user_id: string;
  organization_id: number | null;
  generated_hostname: string;
  custom_domain: string | null;
  custom_domain_alt: string | null;
  /** Set once the custom domain is verified; the site is live (indexable) only then. */
  domain_verified_at?: Date | string | null;
  status: ProjectStatus;
  selected_place_id: string | null;
  selected_place_ids: string[] | string | null;
  primary_place_id: string | null;
  selected_website_url: string | null;
  wrapper: string;
  header: string;
  footer: string;
  step_gbp_scrape: Record<string, unknown> | null;
  step_website_scrape: Record<string, unknown> | null;
  step_image_analysis: Array<{ s3Url: string; description: string }> | null;
  primary_color: string | null;
  template_id: string | null;
  /** Each post type's picked page layout, e.g. { "articles": "editorial" }; missing = Default. */
  single_layouts?: Record<string, unknown> | string | null;
  archived_at: Date | string | null;
  /** The per-site members switch. Absent until the app-side migration has run; absent means off. */
  members_enabled?: boolean | null;
  /** Per-site private layout. Missing during a staggered rollout means disabled. */
  member_base_camp_enabled?: boolean | null;
  member_camp_layout?: { guardianApplication?: { enabled?: boolean; path?: string } } | null;
  /** The per-site courses switch (needs members on). Absent until the app-side migration has run; absent means off. */
  courses_enabled?: boolean | null;
  /** The per-site contact-basics switch. Absent until the app-side migration has run; absent means off. */
  contact_basics_enabled?: boolean | null;
  /** The website's own business facts; only `business` is read here. */
  project_identity?: Record<string, unknown> | null;
  created_at: Date;
  updated_at: Date;
}

// Members-only pages (site members). The renderer only reads these.

/** A page rule. A strict rule with no groups admits nobody; legacy empty rules admit all members. */
export interface MemberPageAccess {
  gatedPath: string;
  groupIds: string[];
  requireGroups: boolean;
}

/** A signed-in, active member of one site and the groups they are in. */
export interface MemberSession {
  /** Presence only, never expose approval metadata to the renderer. */
  guardianRestricted?: true;
  memberId: string;
  groupIds: string[];
}

/** One members-only post of a site: its access row, its id and its address parts. */
export interface GatedPost {
  accessId: string;
  postId: string;
  typeSlug: string;
  postSlug: string;
}

/** The access rule of one members-only post. No groups listed means every active member. */
export interface MemberPostAccess {
  postId: string;
  groupIds: string[];
}

export type GateDecision = 'open' | 'not-found' | 'sign-in' | 'forbidden' | 'allow';

// Page type discriminator
export type PageType = 'sections' | 'artifact';

// Page model
export interface Page {
  id: string;
  project_id: string;
  path: string;
  version: number;
  status: PageStatus;
  generation_status: PageGenerationStatus;
  generation_run_id?: string | null;
  template_page_id: string | null;
  page_type: PageType;
  artifact_s3_prefix: string | null;
  sections: Section[];
  seo_data: SeoData | null;
  created_at: Date;
  updated_at: Date;
}
