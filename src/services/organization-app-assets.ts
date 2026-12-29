import { INTERVIEW_CSS } from "./organization-app-interview";

/**
 * App-owned Base Camp v17, adapted from the supplied dashboard.css + index.html.
 * The native portal supplies content, permissions, form handlers and disclosure state.
 * Keep the app marker as a second boundary if these assets are ever cached elsewhere.
 */
// The frame is ready before the optional Guided bundle. Size its chrome on first paint.
const shell = 'html[data-alloro-app="base-camp"] .am-portal[data-base-camp]';
export const APP_CSS = `
html[data-alloro-app="base-camp"] body { margin:0; font:16px/1.5 Arial,Helvetica,sans-serif }
@media screen {
  @app { --camp-inset:34px; --v17-line:1px solid #dddcd5; --v17-muted:#627174;
    grid-template-columns:225px minmax(0,1fr); background:var(--camp-bg,#f5f3ee) }
  @app .am-camp-side { padding:25px 20px; gap:18px; border-right:var(--v17-line) }
  @app .am-camp-identity { gap:11px; padding:0 4px 18px; border-bottom:var(--v17-line) }
  @app .am-camp-identity img { width:56px; height:56px }
  @app .am-camp-identity strong { font:400 22px/1 var(--am-title) }
  @app .am-camp-identity small { font:500 10px/1.5 var(--am-body); margin-top:6px; letter-spacing:.06em }
  @app .am-nav>a { gap:11px; padding:10px 12px; min-height:41px; font:600 14px/1.5 var(--am-body);
    border-radius:3px; overflow-wrap:anywhere }
  @app .am-nav>a:not(:hover,[aria-current]) { color:#395057 }
  @app .am-nav>a:is(.am-space,.am-overview,.am-courses,.am-community)::before {
    width:22px; height:17px; mask-size:17px 17px }
  @app .am-nav>a[href$="#notes"] { --icon:var(--am-doc) }
  @app .am-nav>a[href$="#builder"]::before { content:"☀"; color:inherit; background:none; mask:none;
    text-align:center; font:17px/1 var(--am-body) }
  @app .am-nav>a[role=button] { margin-top:auto }
  @app .am-camp-bar { width:min(calc(100% - 2 * var(--camp-inset)),1482px); min-height:75px;
    padding:14px 0; border-bottom:var(--v17-line); gap:12px 26px; flex-wrap:nowrap }
  @app .am-camp-bar .am-camp-location { flex:1; display:block; color:var(--v17-muted);
    font:400 13px/1.5 var(--am-body) }
  @app .am-camp-location .am-camp-stage { display:block; padding:0; border:0 }
  @app .am-camp-bar:has(.v17-person) .am-camp-stage { display:none }
  @app .am-camp-bar .v17-book { background:#19312e; color:white; padding:9px 12px; min-height:36px;
    border-radius:6px; font:700 12px/1.5 var(--am-body); text-decoration:none; overflow-wrap:anywhere; max-width:38% }
  @app .am-camp-bar .v17-book:hover { text-decoration:underline }
  @app .am-camp-account { min-width:0; max-width:38% }
  @app .am-camp-account .am-profile-toggle:has(.v17-person) { padding:0; border:0; border-radius:4px;
    white-space:normal; max-width:100%; gap:10px; text-align:left }
  @app .am-camp-account .am-profile-toggle[data-initial]::before { width:37px; height:37px; flex:none;
    background:var(--am-accent); color:white; font:700 14px/1 var(--am-body) }
  @app .am-camp-account .am-profile-toggle:has(.v17-person)::after { content:none }
  @app .v17-person { font:700 14px/1.5 var(--am-body); overflow-wrap:anywhere }
  @app .v17-person small { display:block; font:400 11px/1.5 var(--am-body); color:var(--v17-muted) }
  /* Keep the real guide in a dedicated slot, clear of calendar navigation and form controls. */
  @app .am-camp-side .am-help-slot { margin:0; height:auto; flex:none; width:100% }
  @app .am-camp-side .am-help-slot:empty { display:none }
  @app .am-camp-side:has(.am-help-slot .camp-guide-button:not([hidden])) .am-nav>a[data-guide-page] { display:none }
  @app .camp-guide-panel>div:first-child { flex-wrap:wrap }
  @app .camp-guide-panel .v17-guide-page { color:var(--am-accent); font-size:14px; margin-left:auto }
  @app .camp-guide-panel.camp-tour .v17-guide-page { display:none }
  @app .am-help-slot .camp-guide-button { padding:10px 8px; min-height:50px; height:auto;
    font:700 14px/1.4 var(--am-body); width:100%; white-space:normal; overflow-wrap:anywhere }
  @app .am-help-slot .camp-guide-button::before { content:"✦"; margin-right:8px; color:#e4c39d; font:18px/1 var(--am-body) }
  @app .am-main .camp-greeting { padding:32px 0 25px; gap:0; align-items:center }
  @app .am-main .camp-greeting>.camp-kicker { display:none }
  @app .am-main .camp-greeting h1 { font:400 clamp(35px,4vw,57px)/1.15 var(--am-title);
    letter-spacing:-.045em; margin:0 0 10px; overflow-wrap:anywhere }
  @app .am-main .camp-greeting p { font:400 15px/1.5 var(--am-body); color:var(--v17-muted); margin:0 }
  @app .am-main .camp-greeting h1 em { color:var(--am-accent) }
  @app .guided-date { grid-column:2; grid-row:1/3; font:400 13px/1.5 var(--am-body);
    text-align:right; color:var(--v17-muted); margin:0 0 0 18px }
  @app .am-main>.am-welcome>.am-hero:has(.camp-headline) { margin:0 0 19px; border-radius:4px; min-height:344px }
  @app .am-main .am-welcome>.am-hero:has(.camp-headline) .am-copy { display:flex; gap:0;
    flex-direction:column; align-items:flex-start; padding:34px 35px }
  @app .am-main .am-welcome>.am-hero .camp-kicker { color:#e4c39d; font:700 14px/1.5 var(--am-body) }
  @app .am-main .am-welcome>.am-hero h2.camp-headline { max-width:100%; font-weight:400 }
  @app .am-main .am-welcome>.am-hero p.camp-support { margin:0 0 20px; color:white }
  @app .am-main .am-welcome>.am-hero a.am-camp-next { min-height:45px; padding:12px 18px;
    font:700 14px/1.5 var(--am-body); border-radius:2px; border:0; margin:0 }
  @app .v17-progress { width:min(300px,100%); margin-top:17px; font:400 14px/1.5 var(--am-body); color:#f3f4f3 }
  @app .v17-progress progress { appearance:none; width:100%; display:block; height:6px; border:0; border-radius:6px;
    overflow:hidden; margin:7px 0 0; background:rgba(255,255,255,.25) }
  @app .v17-progress progress::-webkit-progress-bar { background:transparent }
  @app .v17-progress progress::-webkit-progress-value { background:#e4c39d }
  @app .v17-progress progress::-moz-progress-bar { background:#e4c39d }
  @app .camp-overview { gap:18px; margin-top:0 }
  @app .camp-overview .gc-stack { gap:18px }
  @app .camp-overview .camp-block { border:var(--v17-line); padding:23px; box-shadow:none; border-radius:0 }
  @app .camp-overview .camp-block:has(>.camp-schedule) { border-top:5px solid var(--am-accent) }
  @app .am-main .camp-overview .camp-block h2 { font:400 27px/1.15 var(--am-title); letter-spacing:-.03em }
  @app .am-main .camp-overview .camp-row .camp-link { min-height:0; font:700 14px/1.5 var(--am-body);
    color:var(--am-accent); text-decoration:none }
  @app .am-main .camp-overview .camp-row .camp-link:hover { text-decoration:underline }
  @app .camp-overview .gc-calendar>.camp-row { align-items:flex-start }
  @app .camp-overview .gc-nav { margin:14px 0 10px; gap:8px }
  @app .camp-overview .gc-nav h3 { font:400 19px/1.15 var(--am-title) }
  @app .camp-overview .gc-nav button { width:32px; min-width:32px; min-height:36px; padding:0;
    border:var(--v17-line); border-radius:0 }
  @app .camp-overview .gc-grid { gap:3px }
  @app .camp-overview .gc-grid span { font:700 11px/1.5 var(--am-body); color:var(--v17-muted); padding:4px 0 7px }
  @app .camp-overview .v17-calendar-caption { margin:4px 0 0; color:var(--v17-muted); font:400 13px/1.5 var(--am-body) }
  @app .am-main .camp-overview .camp-row button.camp-link { min-height:36px; padding:0 5px; background:transparent }
  @app .camp-overview .gc-grid button { height:38px; font:400 14px/1.5 var(--am-body); border-radius:3px }
  @app .gc-dialog { max-width:min(620px,92vw); max-height:90dvh; overflow:auto }
  @app .am-main .camp-team { padding:22px 24px; border:2px solid var(--am-accent); border-radius:4px;
    background:var(--am-card) }
  @app .am-main .camp-team h2 { font:400 24px/1.15 var(--am-title); color:var(--am-accent) }
  @app .am-main .camp-people { gap:16px }
  @app .am-main .camp-people .camp-block { padding:17px; gap:12px; border:var(--v17-line); box-shadow:none }
  @app .am-main .guided-benefits { padding:22px 24px; border:var(--v17-line); box-shadow:none; border-radius:4px }
  @app .am-main .guided-benefits h2 { font:400 25px/1.15 var(--am-title) }
  @app .am-main .guided-benefits summary span { color:var(--am-accent) }
  @app .am-main .guided-benefits a { min-width:0; background:#faf9f6; border:var(--v17-line);
    text-decoration:none; padding:20px 16px; font:700 16px/1.5 var(--am-body); gap:12px }
  @app .am-main .guided-benefits a:hover { border-color:var(--am-accent) }
  @app .am-main .guided-benefits a::before { content:"↗"; width:34px; flex:none; height:34px; text-align:center;
    border-radius:50%; border:var(--v17-line); background:var(--am-card); color:var(--am-accent); font-size:21px }
  @app .am-main .guided-benefits a::after { color:var(--am-accent) }
  @app .am-main .guided-benefits a[href$="/member-community"]::before { content:"◎" }
  @app .am-main .guided-benefits a[href$="/member-events"]::before { content:"◷" }
  @app .am-main .guided-benefits a[href$="/member-courses"]::before { content:"▤" }
  @app .am-main .am-welcome>.camp-team { margin-block:18px }
  @app .am-main .am-welcome>.guided-benefits { margin-block:18px }
  @app .am-main .am-welcome>.camp-overview { margin-bottom:18px }
  @app .am-main .am-welcome>.camp-section:has([data-alloro-courses]) { margin-top:24px }

  /* Native member pages can arrive inside a website-width wrapper. Give them one app gutter. */
  @app .am-main>.am-part:not(.am-welcome) { padding-top:clamp(22px,2.35vw,36px) }
  @app .am-main>.am-part>:is([data-events],.alloro-community,.alloro-courses) {
    width:100%; max-width:none; padding:0; margin:0 }
  @app .am-main .bcf details { background:var(--am-card); border:var(--v17-line); margin-block:12px;
    padding:12px 18px; border-radius:4px }
  @app .am-main .bcf details summary { cursor:pointer; font-weight:700; padding-block:9px }
  @app .am-main .bcf details summary::marker { color:var(--am-accent) }
  @app .am-main .bcf details p { margin:8px 0; color:var(--v17-muted) }
  @app .am-main .bcf>.tiles+section { margin:28px 0 }
  @app .am-main .bab :is(h1,h2)[tabindex="-1"]:focus-visible {
    outline:2px solid transparent; box-shadow:-3px 0 0 var(--am-accent); padding-left:10px }
  @app .am-main .bab .v17-interview h2[tabindex="-1"]:focus-visible {
    outline-offset:0; box-shadow:none; padding-left:2px }
  @app .bab .v17-handoff { display:grid; grid-template-columns:minmax(0,1fr); gap:18px; border:var(--v17-line);
    border-top:4px solid var(--am-accent); background:#faf9f6; border-radius:4px; padding:clamp(15px,2vw,26px) }
  @app .bab .v17-handoff .v17-row { display:flex; flex-wrap:wrap; align-items:center; gap:12px }
  @app .bab .v17-handoff h3 { font:400 27px/1.14 var(--am-title); letter-spacing:-.03em }
  @app .bab .v17-handoff [role=status]:empty { display:none }
  @app .bab .v17-handoff [data-handoff-status] { padding:6px 12px; border-radius:24px; background:var(--am-soft);
    color:var(--am-depth); font:700 14px/1.5 var(--am-body) }
  @app .bab .v17-handoff [data-handoff-review] { margin-left:auto }
  @app .bab .v17-handoff dl { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:14px; margin:0 }
  @app .bab .v17-handoff dt { color:var(--v17-muted); font:700 12px/1.5 var(--am-body);
    letter-spacing:.07em; text-transform:uppercase }
  @app .bab .v17-handoff dd { font:700 16px/1.5 var(--am-body); margin:3px 0 0 }
  @app .bab .v17-share { min-width:0; display:grid; grid-template-columns:minmax(0,1fr); gap:10px; border:0; margin:0; padding:0 }
  @app .bab .v17-share legend { font:400 22px/1.25 var(--am-title); padding:0 0 12px }
  @app .bab .v17-share label { display:grid; cursor:pointer; grid-template-columns:21px minmax(0,1fr); gap:12px;
    padding:15px; border:var(--v17-line); border-radius:4px; background:var(--am-card); line-height:1.5 }
  @app .bab .v17-share label:has(:checked) { border-color:var(--am-depth) }
  @app .bab .v17-share label span span { display:block; margin-top:4px; white-space:pre-wrap }
  @app .bab .v17-share .v17-consent { background:transparent; border:0; padding:12px 0 }
  @app .bab .v17-share input[type=checkbox] { margin:2px 0 0 }
  @app .bab .v17-share button:disabled { opacity:.6; cursor:not-allowed }
}
@media screen and (max-width:899.98px) {
  @app { --camp-inset:15px; display:grid; grid-template-columns:51px minmax(0,1fr);
    grid-template-rows:auto auto auto 1fr }
  @app .am-camp-side { display:contents }
  @app .am-camp-identity { display:none }
  @app .am-menu-toggle { grid-column:1; grid-row:1; align-self:stretch;
    margin-left:var(--camp-inset); padding:0; font-size:0; border:0; border-bottom:var(--v17-line); border-radius:0 }
  @app .am-camp-side .am-menu-toggle:focus-visible { outline-offset:-3px; border-radius:3px }
  @app .am-menu-toggle::before { width:13px; height:11px;
    background:linear-gradient(currentColor,currentColor) no-repeat center/100% 1.5px }
  @app .am-menu-toggle[aria-expanded=true]::before { height:2px }
  @app .am-camp-bar { grid-row:1; grid-column:2; gap:10px; width:auto; padding:10px 0;
    min-height:69px; margin:0 var(--camp-inset) 0 0 }
  @app .am-camp-bar:has(>a) .am-camp-location { flex:1; font-size:11px }
  @app .am-camp-bar .v17-book { padding:6px 7px; line-height:1.25; max-width:min(40%,155px) }
  @app .am-camp-account .am-profile-toggle[data-initial]::before { width:30px; height:35px }
  @app .am-camp-account { max-width:30% }
  @app .v17-person small { display:none }
  @app .am-camp-side .am-nav { grid-row:2; grid-column:1/-1; padding:15px; background:var(--am-card) }
  @app .am-camp-side .am-help-slot { grid-row:3; grid-column:1/-1; padding:0 15px 15px; background:var(--am-card) }
  @app .am-camp-side:has(.am-nav[hidden]) .am-help-slot { display:none }
  @app>.am-main { grid-row:4; grid-column:1/-1 }
  @app .am-main .camp-greeting h1 em { color:var(--am-accent) }
  @app .guided-date { display:none }
  @app .am-main .camp-greeting { padding:22px 0 17px }
  @app .am-main .camp-greeting h1 { font-size:35px }
  @app .camp-overview { gap:13px }
  @app .camp-overview .camp-block, @app .am-main .camp-team, @app .am-main .guided-benefits { padding:18px }
  @app .am-main .camp-people { grid-template-columns:1fr }
}
@media screen and (max-width:760px) {
  @app .am-main .am-welcome>.am-hero:has(.camp-headline) .am-copy { padding:26px }
  @app .am-main .am-welcome>.am-hero h2.camp-headline { font-size:35px }
  @app .am-main .camp-overview .camp-block h2 { font-size:25px }
}
@media screen and (max-width:540px) {
  @app .am-camp-bar .v17-book { max-width:min(36%,100px) }
  @app .bab .v17-handoff dl { grid-template-columns:minmax(0,1fr) }
  @app .bab .v17-handoff button { width:100%; text-align:center }
  @app .bab .v17-handoff { padding:14px; gap:14px }
  @app .bab .v17-share label { padding:10px; gap:8px }
}
@media screen and (max-width:350px) {
  @app .v17-person { display:none }
  @app .camp-guide-panel>div:first-child:has(.v17-guide-page) { font-size:14px; gap:6px }
  @app .camp-guide-panel .v17-guide-page+.camp-link { padding-inline:4px }
}
`.replace(/@app/g, shell) + INTERVIEW_CSS;

export const APP_JS = String.raw`(() => {
  "use strict";
  if (document.documentElement.dataset.alloroApp !== "base-camp") return;
  const selector = ".am-portal[data-base-camp]";
  function decorate(frame) {
    const account = frame.querySelector('.am-nav a[role="button"]');
    const config = account && account.campLayout;
    const bar = frame.querySelector(".am-camp-bar");
    const side = frame.querySelector(".am-camp-side");
    if (!bar || !config || !side) return;
    const slot = bar.querySelector(".am-help-slot");
    if (slot) {
      side.append(slot);
      // Keep one Guide control while page help is available. The full guide stays
      // reachable inside the dialog and returns to the menu on pages without help.
      const page = side.querySelector('.am-nav>a[href="/member-guide"]:not([hidden])');
      if (page && !config.guardian && config.guide?.name === page.textContent.trim()) {
        page.setAttribute("data-guide-page", "");
        slot.addEventListener("click", () => {
          const dialog = frame.querySelector(".camp-guide-panel[open]");
          const close = dialog?.querySelector("div:first-child > .camp-link");
          if (!close || dialog.querySelector('a[href="/member-guide"]')) return;
          const full = document.createElement("a");
          full.className = "v17-guide-page";
          full.href = "/member-guide";
          full.textContent = "Full guide";
          close.before(full);
        });
      }
    }
    const title = side.querySelector(".am-camp-identity strong");
    const location = bar.querySelector(".am-camp-location");
    if (title && location && location.childElementCount && !location.querySelector(".v17-prefix")) {
      const prefix = document.createElement("bdi");
      prefix.className = "v17-prefix";
      prefix.textContent = title.textContent + " / ";
      location.prepend(prefix);
    }
    const profile = bar.querySelector(".am-profile-toggle");
    if (profile && typeof config.memberName === "string" && config.memberName.trim() && !profile.querySelector(".v17-person")) {
      const name = document.createElement("span");
      name.className = "v17-person";
      name.textContent = config.memberName;
      const stage = bar.querySelector(".am-camp-stage");
      if (stage && stage.textContent) {
        const label = document.createElement("small");
        label.textContent = stage.textContent + " member";
        name.append(label);
      }
      profile.setAttribute("aria-label", "Profile, " + config.memberName);
      profile.dataset.initial = Array.from(config.memberName.trim())[0].toLocaleUpperCase();
      profile.replaceChildren(name);
    }
    const book = side.querySelector('.am-nav a[href="/member-book"]:not([hidden])');
    if (book && !config.guardian && !bar.querySelector(".v17-book")) {
      const shortcut = document.createElement("a");
      shortcut.className = "v17-book";
      shortcut.href = book.href;
      shortcut.textContent = book.textContent;
      const accountSlot = bar.querySelector(".am-camp-account");
      bar.insertBefore(shortcut, accountSlot);
    }
    const calendar = frame.querySelector(".camp-overview .gc-calendar");
    if (calendar && !calendar.querySelector(".v17-calendar-caption")) {
      const caption = document.createElement("p");
      caption.className = "v17-calendar-caption";
      caption.textContent = "Your scheduled events and appointments";
      calendar.querySelector(":scope > .camp-row")?.after(caption);
    }
    // Preserve the order of configured sections. Benefits is an additional guided section.
    const team = frame.querySelector(".am-welcome > .camp-team:not([hidden])");
    const benefits = frame.querySelector(".am-welcome > .guided-benefits");
    if (team && benefits && team.nextElementSibling !== benefits) team.after(benefits);
  }
  const observer = new MutationObserver(mount);
  function mount() {
    const frame = document.querySelector(selector);
    if (!frame) return;
    decorate(frame);
    if (frame.hasAttribute("data-camp-ready") || !frame.querySelector(".am-welcome")) observer.disconnect();
  }
  observer.observe(document.body, { subtree:true, attributes:true, attributeFilter:["data-base-camp","data-camp-ready"] });
  mount();
})();`;
