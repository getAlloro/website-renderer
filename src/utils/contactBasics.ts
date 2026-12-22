/**
 * Contact basics: when a website's
 * `contact_basics_enabled` switch is on, the page tells Google who the business
 * is and gives a visitor one tap to reach it.
 *
 *   1. Home page only: one schema.org LocalBusiness block per location, built
 *      from the business details Alloro already holds, added only when the
 *      page's own schema carries no business with an address and a phone.
 *   2. Every page of a local business: a small call / contact bar, fixed to the bottom of a phone
 *      screen and floating at the bottom right on a wider one, so it is in the
 *      first screen without moving the owner's own layout.
 *
 * ⛔ NOTHING IS INVENTED. A block is emitted only with a real name and street
 * address on file; a call link only with a real phone; a message link only to a
 * published contact page. A site with none of these is served unchanged.
 * ⛔ OFF BY DEFAULT. The column is absent until the Alloro migration has run,
 * and absent means off, exactly as `members_enabled` is read.
 *
 * Part 1 alone can also run on EVERY site through the env switch
 * SITE_BUSINESS_SCHEMA_ENABLED (absent = off). It is invisible to visitors, so
 * it needs no owner's okay; the bar (part 2) stays behind the per-site switch.
 * A business with no street address gets one smaller node (type, name, URL, and
 * a phone only when one is real), typed Organization when no Google category is
 * on file: an author or an online brand is not a LocalBusiness.
 */

type Json = Record<string, unknown>;

/**
 * The platform-wide business-schema switch: when "true", every site's home page
 * gets its business schema even with the per-site switch off. Absent = off.
 */
export const BUSINESS_SCHEMA_ENV = 'SITE_BUSINESS_SCHEMA_ENABLED';
export function isBusinessSchemaEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[BUSINESS_SCHEMA_ENV] === 'true';
}

export interface BusinessLocation {
  name: string | null;
  street: string | null;
  city: string | null;
  region: string | null;
  postalCode: string | null;
  country: string | null;
  phone: string | null;
  /** Lowercase weekday -> { open: "08:00", close: "17:00" }. */
  hours: Record<string, { open: string; close: string }> | null;
  category: string | null;
}

export interface ContactBasicsFacts {
  businessName: string | null;
  /** The Google category when no location carries one with an address (e.g. a service-area business). */
  category?: string | null;
  locations: BusinessLocation[];
  /** Path of a published contact page, e.g. "/contact". */
  contactPath: string | null;
}

const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

/**
 * The schema.org type for a Google category. A business with no category on
 * file is an Organization: calling an author, a nonprofit or an online brand a
 * LocalBusiness would tell Google something untrue.
 */
const TYPE_BY_CATEGORY: Array<[RegExp, string]> = [
  [/software|online|internet|e-?commerce/i, 'Organization'],
  [/dent|orthodont|endodont|periodont|oral surg|prosthodont/i, 'Dentist'],
  [/plumb/i, 'Plumber'],
  [/electric/i, 'Electrician'],
  [/roof/i, 'RoofingContractor'],
  [/hvac|heating|air condition/i, 'HVACBusiness'],
  [/contractor|construction|floor|wall|paving|concrete|remodel/i, 'HomeAndConstructionBusiness'],
  [/restaurant|grill|pizza|deli|cuisine|sushi/i, 'Restaurant'],
];
export function businessType(category: string | null): string {
  if (!category) return 'Organization';
  return TYPE_BY_CATEGORY.find(([re]) => re.test(category))?.[1] ?? 'LocalBusiness';
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const isObj = (v: unknown): v is Json => v !== null && typeof v === 'object' && !Array.isArray(v);

/** One location's stored `business_data` (Google profile shape) -> a BusinessLocation. */
export function locationFromBusinessData(data: unknown): BusinessLocation | null {
  if (!isObj(data)) return null;
  const a = isObj(data.address) ? data.address : {};
  const street = [str(a.street), str(a.suite)].filter(Boolean).join(', ') || null;
  const hours: BusinessLocation['hours'] = {};
  if (isObj(data.hours)) {
    for (const day of DAYS) {
      const h = data.hours[day];
      if (isObj(h) && str(h.open) && str(h.close)) hours[day] = { open: str(h.open)!, close: str(h.close)! };
    }
  }
  const categories = Array.isArray(data.categories) ? data.categories.filter((c) => typeof c === 'string') : [];
  return {
    name: str(data.name),
    street,
    city: str(a.city),
    region: str(a.state),
    postalCode: str(a.zip),
    country: str(a.country),
    phone: str(data.phone),
    hours: Object.keys(hours).length ? hours : null,
    category: (categories[0] as string) || null,
  };
}

/** The website's own business facts (`project_identity.business`), which keep the address as one string. */
export function locationFromIdentity(business: unknown): BusinessLocation | null {
  if (!isObj(business)) return null;
  return {
    name: str(business.name),
    street: str(business.address),
    city: str(business.city),
    region: str(business.state),
    postalCode: str(business.zip),
    country: null,
    phone: str(business.phone),
    hours: null,
    category: str(business.category),
  };
}

/** Every node in a JSON-LD value, nested ones included (subOrganization, location, @graph...). */
function walkNodes(value: unknown, out: Json[] = []): Json[] {
  if (Array.isArray(value)) value.forEach((v) => walkNodes(v, out));
  else if (isObj(value)) {
    if (value['@type']) out.push(value);
    Object.values(value).forEach((v) => walkNodes(v, out));
  }
  return out;
}

const types = (n: Json): string[] => ([] as unknown[]).concat(n['@type']).map(String);

/** True when the page already describes a business (not a bare Organization) with an address and a phone. */
export function pageHasBusinessSchema(schemaJson: unknown): boolean {
  return walkNodes(schemaJson).some(
    (n) => n.address && n.telephone && !types(n).every((t) => t === 'Organization' || t === 'WebSite')
  );
}

/** An Organization node the page already carries with an address and a phone, used when nothing else is on file. */
export function locationFromPageSchema(schemaJson: unknown): BusinessLocation | null {
  const n = walkNodes(schemaJson).find((x) => x.address && x.telephone);
  if (!n) return null;
  const a = isObj(n.address) ? n.address : {};
  return {
    name: str(n.name),
    street: typeof n.address === 'string' ? str(n.address) : str(a.streetAddress),
    city: str(a.addressLocality),
    region: str(a.addressRegion),
    postalCode: str(a.postalCode),
    country: str(a.addressCountry),
    phone: str(n.telephone),
    hours: null,
    category: null,
  };
}

/** schema.org LocalBusiness nodes for every location with a name and a street address. */
export function buildLocalBusinessNodes(facts: ContactBasicsFacts, url: string): Json[] {
  return facts.locations
    .filter((l) => (l.name || facts.businessName) && l.street)
    .map((l) => {
      const node: Json = {
        '@context': 'https://schema.org',
        '@type': l.category ? businessType(l.category) : 'LocalBusiness',
        name: l.name || facts.businessName,
        url,
        address: Object.fromEntries(
          Object.entries({
            '@type': 'PostalAddress',
            streetAddress: l.street,
            addressLocality: l.city,
            addressRegion: l.region,
            postalCode: l.postalCode,
            addressCountry: l.country,
          }).filter(([, v]) => v)
        ),
      };
      if (l.phone) node.telephone = l.phone;
      if (l.hours) {
        node.openingHoursSpecification = DAYS.filter((d) => l.hours![d]).map((d) => ({
          '@type': 'OpeningHoursSpecification',
          dayOfWeek: `https://schema.org/${d[0].toUpperCase()}${d.slice(1)}`,
          opens: l.hours![d].open,
          closes: l.hours![d].close === '24:00' ? '23:59' : l.hours![d].close,
        }));
      }
      return node;
    });
}

/** Every JSON-LD value already in the assembled page; a block that does not parse is skipped. */
export function jsonLdInHtml(html: string): unknown[] {
  const out: unknown[] = [];
  for (const m of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      out.push(JSON.parse(m[1]));
    } catch {
      /* not ours to fix here */
    }
  }
  return out;
}

/** True when the page's own schema already names the business in any form. */
export function pageNamesBusiness(schemaJson: unknown): boolean {
  return walkNodes(schemaJson).some((n) => !!str(n.name) && !types(n).every((t) => t === 'WebSite' || t === 'WebPage'));
}

/**
 * One smaller node for a business with no street address on file (service-area,
 * author, online brand): its type, name and URL, plus a phone only when one is
 * really on file or already on the page. No address is ever made up.
 */
export function buildNoAddressNode(facts: ContactBasicsFacts, url: string, pagePhone: string | null): Json | null {
  const name = facts.businessName || facts.locations.find((l) => l.name)?.name || null;
  if (!name) return null;
  const category = facts.locations.find((l) => l.category)?.category ?? facts.category ?? null;
  const node: Json = { '@context': 'https://schema.org', '@type': businessType(category), name, url };
  const phone = facts.locations.find((l) => l.phone)?.phone || pagePhone;
  if (phone && phoneLink(phone)) node.telephone = phone;
  return node;
}

/**
 * The home page's business schema, the part that needs no owner's okay: it is
 * read by search engines and never shown to a visitor. Address nodes when a
 * street address is on file; otherwise one smaller node; nothing when the page
 * already describes the business.
 */
export function applyBusinessSchema(
  html: string,
  facts: ContactBasicsFacts,
  page: { path: string; schemaJson: unknown },
  servingHost: string,
  serialize: (schema: unknown) => string
): string {
  if (page.path !== '/' || html.includes('data-alloro-contact-basics-schema')) return html;
  // Read what the finished page already says, not only the stored schema: a
  // template or snippet can add its own block, and a duplicate helps no one.
  const onPage = [page.schemaJson, ...jsonLdInHtml(html)];
  if (pageHasBusinessSchema(onPage)) return html;
  const url = `https://${servingHost}/`;
  let nodes = buildLocalBusinessNodes(facts, url);
  if (!nodes.length && !pageNamesBusiness(onPage)) {
    const one = buildNoAddressNode(facts, url, phoneFromHtml(html));
    nodes = one ? [one] : [];
  }
  if (!nodes.length) return html;
  const blocks = nodes.map((n) => `<script type="application/ld+json" data-alloro-contact-basics-schema>${serialize(n)}</script>`).join('\n');
  return html.replace(/<\/head>/i, () => `${blocks}\n</head>`);
}

/** "+1 (555) 123-4567" -> { href: "+15551234567", label: "(555) 123-4567" }. */
export function phoneLink(raw: string | null): { href: string; label: string } | null {
  if (!raw) return null;
  const digits = raw.replace(/[^\d+]/g, '');
  const bare = digits.replace(/\D/g, '');
  if (bare.length < 7) return null;
  if (bare.length === 10 || (bare.length === 11 && bare.startsWith('1'))) {
    const d = bare.slice(-10);
    return { href: `+1${d}`, label: `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` };
  }
  return { href: digits.startsWith('+') ? digits : `+${bare}`, label: raw.trim() };
}

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const BAR_CSS =
  '.alloro-cb{position:fixed;left:0;right:0;bottom:0;z-index:2147483000;display:flex;gap:8px;padding:10px 12px;' +
  'padding-bottom:calc(10px + env(safe-area-inset-bottom));background:#fff;border-top:1px solid rgba(0,0,0,.12);' +
  'box-shadow:0 -2px 12px rgba(0,0,0,.08);font:inherit}' +
  '.alloro-cb a{flex:1;display:flex;align-items:center;justify-content:center;min-height:44px;padding:0 16px;' +
  'border-radius:999px;font-size:16px;font-weight:600;text-decoration:none;line-height:1.2;text-align:center;white-space:nowrap}' +
  '.alloro-cb .alloro-cb__num{display:none}' +
  '.alloro-cb .alloro-cb__call{background:#111;color:#fff}' +
  '.alloro-cb .alloro-cb__msg{background:#fff;color:#111;border:1px solid #111}' +
  'body{padding-bottom:72px}' +
  '@media (min-width:768px){.alloro-cb{left:auto;right:16px;bottom:16px;border:1px solid rgba(0,0,0,.12);' +
  'border-radius:999px;padding:8px}.alloro-cb a{flex:none}.alloro-cb .alloro-cb__num{display:inline}body{padding-bottom:0}}';

/** The bar's markup, or '' when there is nothing real to link to. */
export function renderContactBar(facts: ContactBasicsFacts, currentPath: string, pagePhone: string | null): string {
  // ⛔ Only a local business that serves walk-in or call-in customers gets the bar. A nonprofit, an
  // author, an online brand or a product (no Google category, or a non-local one) is reached by its
  // own main action (give, buy, request a demo), and a floating Call button there would be wrong.
  const category = facts.locations.find((l) => l.category)?.category ?? facts.category ?? null;
  if (businessType(category) === 'Organization') return '';
  const phone = phoneLink(facts.locations.find((l) => l.phone)?.phone || pagePhone);
  const contact = facts.contactPath && facts.contactPath !== currentPath ? facts.contactPath : null;
  if (!phone && !contact) return '';
  const name = facts.businessName || facts.locations.find((l) => l.name)?.name || 'us';
  const links = [
    phone ? `<a class="alloro-cb__call" href="tel:${esc(phone.href)}" aria-label="Call ${esc(phone.label)}">Call<span class="alloro-cb__num">&nbsp;${esc(phone.label)}</span></a>` : '',
    contact ? `<a class="alloro-cb__msg" href="${esc(contact)}">Send a message</a>` : '',
  ].join('');
  return `<style>${BAR_CSS}</style><nav class="alloro-cb" data-alloro-contact-basics aria-label="Contact ${esc(name)}">${links}</nav>`;
}

/** The first tel: link already on the page, so a phone the owner put on the site is the one the bar dials. */
export function phoneFromHtml(html: string): string | null {
  const m = html.match(/href=["']tel:([^"']+)["']/i);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    // A mistyped link ("tel:+1%2") is no phone number: no Call button, and the page still renders.
    return null;
  }
}

/**
 * Apply both parts to one assembled page. `serialize` is the renderer's JSON-LD
 * serializer, so a stored value can never close the script element.
 */
export function applyContactBasics(
  html: string,
  facts: ContactBasicsFacts,
  page: { path: string; schemaJson: unknown },
  servingHost: string,
  serialize: (schema: unknown) => string
): string {
  if (html.includes('data-alloro-contact-basics')) return html;
  const out = applyBusinessSchema(html, facts, page, servingHost, serialize);
  const bar = renderContactBar(facts, page.path, phoneFromHtml(out));
  if (!bar) return out;
  return /<\/body>/i.test(out) ? out.replace(/<\/body>/i, () => `${bar}\n</body>`) : out + bar;
}
