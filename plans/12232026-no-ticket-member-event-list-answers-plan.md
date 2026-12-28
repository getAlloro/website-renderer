# Member event sign-ups forward a "choose several" answer

Date: 2026-12-23. No ticket. Minor change, one input check. Part of Alloro plan
`plans/12182026-event-question-choose-several` (feature `vv-event-2b`, risk R6), ruled by the architect.

## Problem
Alloro events can ask a "choose several" question, answered as a list of picks: `answers: { q: ["Vegan", "Gluten free"] }`.
`parseEventExtras` in `src/routes/member-door-inputs.ts` accepted only a string per answer, so `parseEventSignup` and
`parseEventWaitlist` returned null and the member door answered 400 for `/_members/events/:slug/reserve`, `/checkout`
and `/waitlist`. A signed-in member could not sign up once they ticked a pick. Visitors who are not signed in call the
app directly and were not affected. The app turns the question type on with a switch that is off in production.

## Change
- An answer is a string of at most 2000 characters (unchanged), or a list of 0 to 12 strings, each at most 120
  characters: the same bounds as the app's `pickedAnswer` (`src/validation/eventAnswers.schemas.ts`, from
  `EVENT_QUESTION_CHOICES_MAX` and `EVENT_QUESTION_CHOICE_MAX` in `src/config/siteEvents.ts`).
- Named constants `EVENT_ANSWER_PICKS_MAX` and `EVENT_ANSWER_PICK_MAX`; type `Record<string, string | string[]>`.
- Never stricter than the app: an empty list passes. The app still judges which picks are allowed and how many.
- The list is forwarded unchanged and in order. The 8-answer and 16 KiB limits are unchanged.

## Risk and blast radius
- Only the three member event write paths. Anything that passed before passes the same way.
- A list the app would refuse by shape is refused here first (400, no app call).

## Acceptance
1. A list answer (with an empty list, a 120-character pick, and a full 12-pick list) is forwarded unchanged and in
   order on reserve, checkout and waitlist.
2. 13 picks, a 121-character pick, a number, `null` or a nested list inside the list, and an object answer each give
   400 with no app call.
3. Existing string cases still pass. `npm run build`, `node --test tests/*.test.cjs`, `npm run lint` and
   `npm run check:form-contract` pass.
4. Break tests: 12→13, 12→11, 120→121, 120→119, no pick check, and refusing an empty list each turn a test red.
5. On the dev renderer, a signed-in `[TEST]` member signs up with two picks to a member-only event (Alloro QA item 6).

## Rollback
Revert the merge commit on `main`; the deploy redeploys the old build. Production is safe either way while the app's
`EVENT_QUESTION_MULTI_ENABLED` switch is off. Turn-on order for production: this change live first, then the switch.

## Definition of done
Merged on the owner's word and deployed before the app switch is turned on in production.
