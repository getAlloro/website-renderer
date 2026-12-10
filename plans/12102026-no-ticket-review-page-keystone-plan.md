# Keystone default for managed review pages

## Problem statement

Already-published managed review pages outside the Keystone layer can show the heading, intro, and review links as unstyled text. A renderer default needs to reach those same published versions on the next GET.

## Context summary

Dan's approved brief covers the public renderer and supplies all five acceptance items. The renderer already assembles normalized section rows, snippets, site chrome, and page SEO before it applies optional module styling.

## Existing patterns to follow

Follow the members default's single marked stylesheet and reuse the renderer's site-style and readable-primary checks. Keep the public route orchestration thin and the default in a single-purpose renderer utility (Code Constitution §2.1, §4.3, §7.2). No dependency or data-path changes (§4.4, §11.4).

## Proposed approach

Apply the default during public section-page assembly. Require the resolved path to be /review and a normalized stored section named review with the managed section root. Mark the actual opening tag in the response only, while the stored name is still associated with its HTML. Explicit inline review CSS opts out. Keep the linked-sheet case’s layout above the renderer resets without raising the appearance rules above linked author colors. Leave the linked action’s inherited text color intact. Keep the preferred fill when it contrasts with that resolved label. Where the label conflicts, choose a readable neutral fill without overriding a fill from the site's stylesheet. Outside browsers with relative color support, that linked-sheet fallback is an outline.

## Risk analysis

Ownership checks keep ordinary owner pages, other routes, and neighboring modules outside the change. Readable color pairs use the renderer's existing contrast calculation. No stored row, snippet, link, indexing metadata, or site chrome needs to be changed. No new external dependency or request.

## Definition of done

| Item | Acceptance | Expected signal |
| --- | --- | --- |
| 1 | Old and fresh managed sections work without a template row or Keystone layer. | At 390px and 1440px each shows warm paper, a centered left-aligned column, and a filled action. At 320px a long action label wraps with no horizontal scroll. The focused link has a visible outline, action text reaches 4.5:1, and header and footer match baseline. |
| 2 | Keystone uses site type and a legible brand action, including a light primary, and preserves intentional review CSS and surrounding content. | Computed fonts and colors match the fixture, a second application keeps one stylesheet, and comparisons show the adjacent owner section, another module, navigation, and footer retain their appearance. |
| 3 | Shared and personal destinations retain their behavior. | The one-location link is exact, two named links retain their order and addresses, and the existing fragment snippet narrows a valid link to its location and clears the fragment. Missing or unknown locations keep the shared choices. No link is followed. |
| 4 | Owner wording, link attributes, and indexing policy are preserved. | Exact fixture heading and intro, routing and privacy attributes, and noindex/nofollow survive the GET. Owner-created /review and an unrelated path have byte-identical response bodies against baseline. |
| 5 | A renderer change reaches a saved page without republishing and can be reverted. | Before, after, and reverted GETs use the same synthetic page ID and version. The only response additions are the default stylesheet and its root marker, and the reverted response matches baseline byte for byte. The fixture adapter accepts reads only. |

Run the renderer build, typecheck, lint, form-contract check, and Node tests. Capture local browser measurements and phone/desktop screenshots with synthetic data. Record evidence and leave deployment for separate approval.

## Rollback plan

Revert the renderer release to remove the style on the next GET. The same saved page and review snippet remain in use throughout.
