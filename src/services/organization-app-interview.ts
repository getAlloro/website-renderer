/** V17 interview with local app theme values. No effect outside a member interview. */
export const INTERVIEW_CSS = `
html[data-alloro-app] [data-guided] .am-main .bab:has(.v17-interview){padding:0 0 36px}
html[data-alloro-app] .bab:has(.v17-interview)>:is(.camp-kicker,.bab-title){display:none}
html[data-alloro-app] [data-guided] .bab-work:has(.v17-interview){padding:0;border:0;background:none;min-width:0;container-type:inline-size}
html[data-alloro-app] .bab .v17-interview{width:100%;color:var(--am-ink,#23383d);font:16px/1.55 Arial,Helvetica,sans-serif;
  --ink:var(--am-depth,#152d38);--wine:var(--am-accent,#961b38);--rule:1px solid #deded8}
.bab .v17-interview .v17-journey{border:var(--rule);border-radius:9px;background:white}
.bab .v17-interview .v17-journey summary{display:flex;align-items:center;gap:24px;padding:15px 18px;cursor:pointer;color:var(--ink)}
.bab .v17-journey summary::-webkit-details-marker{display:none}
.bab .v17-journey summary>span:first-child{display:grid;gap:3px;font-size:12px;font-weight:600;line-height:1.55;margin-right:auto;color:#657278}
.bab .v17-journey summary strong{font-size:16px;line-height:1.3;color:var(--ink)}
.bab .v17-journey summary b{font:700 13px/1.4 Arial,sans-serif;color:var(--wine)}
.bab .v17-journey summary b:after{content:"⌄";display:inline-block;margin-left:5px}
.bab .v17-journey[open] summary b:after{transform:rotate(180deg)}
.bab .v17-journey ol{columns:2;padding:0 30px 0 42px;font-size:15px}
.bab .v17-journey li[aria-current]{font-weight:bold;color:var(--wine)}
.bab .v17-track{display:flex;gap:4px;width:140px;max-width:35%}
.bab .v17-journey .v17-track{width:112px}
.bab .v17-track i{height:5px;background:#e6e4df;border-radius:4px;flex:1}
.bab .v17-track i:first-child{background:var(--wine)}
html[data-alloro-app] .bab .v17-interview>:is(h1,p,.v17-decision,.v17-question){max-width:1040px;margin-inline:auto}
html[data-alloro-app] [data-guided] .bab .v17-interview h1{font:400 clamp(30px,3.5cqw,44px)/1.12 Georgia,serif;color:var(--ink);letter-spacing:-.055em;margin-block:30px 10px}
html[data-alloro-app] [data-guided] .bab .v17-interview>p{margin-block:0;color:#52646b;font:16px/1.55 Arial,sans-serif}
.bab .v17-interview .v17-decision{display:flex;align-items:center;justify-content:space-between;padding:22px 0 18px;font-size:13px;color:#607078;gap:6px}
.bab .v17-question{background:#fff;border:var(--rule);padding:24px;scroll-margin:14px}
.bab .v17-step{display:flex;align-items:center;gap:8px;font-size:14px;margin-bottom:12px;color:#627174}
html[data-alloro-app] .bab .v17-step progress{flex:1;min-width:18px;height:6px;margin:0;border-radius:0;appearance:none;accent-color:var(--wine)}
.bab .v17-step progress::-webkit-progress-bar{background:#e2e5df}
.bab .v17-step progress::-webkit-progress-value{background:var(--wine)}
html[data-alloro-app] [data-guided] .bab .v17-question h2{font:400 26.4px/1.15 Georgia,serif;color:inherit;letter-spacing:-.035em;margin:0;padding:2px 2px 0}
html[data-alloro-app] [data-guided] .bab .v17-question .v17-helper{font:14px/1.4 Arial,sans-serif;color:#627174;max-width:none;margin:-3px 2px 9px}
html[data-alloro-app] .bab .v17-question .bab-field{display:grid;margin:0 2px;font-size:16px;line-height:1.4;gap:9px;font-weight:bold;color:var(--ink)}
html[data-alloro-app] [data-guided] .bab .v17-question .bab-field textarea{width:100%;margin:0;background:white;height:150px;min-height:140px;border:1px solid #aab5b5;padding:12px 13px;border-radius:2px;font:400 16px/1.55 Arial,sans-serif;resize:vertical}
.bab .v17-question .bab-field textarea::placeholder{color:#78878b}
.bab .v17-question .v17-answer-tip{background:#f5f2ec;border:var(--rule);padding:17px;margin:31px 2px 22px}
.bab .v17-answer-tip strong{font-size:17px}
html[data-alloro-app] [data-guided] .bab .v17-answer-tip p{font-size:15px}
.bab .v17-question .bab-row{margin-bottom:15px}
@container(max-width:650px){
  .bab .v17-interview .v17-journey summary{padding:12px;gap:9px;flex-wrap:wrap}
  .bab .v17-journey .v17-track{display:none}
  .bab .v17-journey ol{columns:1}
  .bab .v17-decision .v17-track{width:100px}
}
@container(max-width:520px){
  .bab .v17-question{padding:18px}
}
`;
