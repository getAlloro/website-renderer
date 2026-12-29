import { isFirstScreenLoadingEnabled, firstBackgroundUrl, prioritizeFirstImage, lazyLoadImages, injectHeroPreload } from './firstScreenLoading';
import type { Section, SeoData } from '../types';
import { schemaForServing } from './schemaServing';
import { withAlloroCredit } from './alloro-credit';
import { FORM_MEMBERS_ONLY_ATTRIBUTE } from '../lib/formMembersOnly';
import { MEMBER_LOGIN_PATH } from '../middleware/memberSession';

// Members-only forms (getAlloro/alloro plans/12082026-member-form-group-gate, B6). The words match the app's
// FORM_MEMBERS_ONLY_MESSAGE (config/formSendAccess.ts) and formForbidden (SiteMembersPublicError.ts). They go
// into the script inside single quotes, so they must never contain a quote or a backslash.
const MEMBER_FORM_SEND_PATH = '/_members/forms/submit';
const MEMBER_FORM_SIGN_IN_MESSAGE = 'This form is for members. Sign in to send it.';
const MEMBER_FORM_FORBIDDEN_MESSAGE = 'Your membership does not include this form.';

// Photos on a form (getAlloro/alloro plans/12102026-form-photo-upload). The limits mirror the app's
// src/config/formPhotoUploads.ts; the app is the real check and answers 413/415/400 with a message.
// The words go into the script inside single quotes, so they must never contain a quote or a backslash.
const FORM_PHOTO_MAX_FILES = 5;
const FORM_PHOTO_MAX_BYTES = 10 * 1024 * 1024;
const FORM_PHOTO_LIMIT_MESSAGE = 'You can attach up to 5 photos, 10 MB each.';
const FORM_PHOTO_MEMBERS_MESSAGE = 'Photos cannot be sent with this members form yet. Remove them and send again.';

/**
 * Generates an inline <script> that auto-intercepts all forms on the page
 * and POSTs their contents to the Alloro form-submission API.
 * Forms with `data-alloro-ignore` are skipped.
 *
 * Security layers injected:
 * - Honeypot hidden field (_hp) — bots fill it, humans don't
 * - Timestamp (_ts) — recorded at page load, validated server-side
 */
export function buildFormScript(projectId: string, apiBase: string, guardianNonce?: string): string {
  return `<script data-alloro-form-handler${guardianNonce ? ' nonce="' + guardianNonce + '"' : ''}>
(function(){
  'use strict';
  var _ts=Date.now();
  var _jsc=_ts;for(var i=0;i<1000;i++){_jsc=((_jsc*1103515245+12345)&0x7fffffff);}
  // FIRST-TOUCH ATTRIBUTION. Captured once per session, on the first page seen,
  // so the channel recorded is the one that brought the visitor to THIS visit.
  // The referrer goes up RAW: classification stays server-side in
  // controllers/websiteContact/feature-utils/sourceAttribution.ts, where it is
  // testable and earns the stronger client_referrer tier. An empty capture is
  // still stored - presence of the key marks "first page seen", so a later
  // internal referrer can never masquerade as the entry channel.
  // Storage failures (private mode, disabled) must never break the form.
  var _ft=null;
  ${guardianNonce ? '' : `try{
    var _ftRaw=window.sessionStorage.getItem('_alloro_ft');
    if(_ftRaw){_ft=JSON.parse(_ftRaw);}
    if(!_ft||typeof _ft!=='object'){
      var _um=window.location.search.match(/[?&]utm_source=([^&#]*)/);
      var _u='';
      if(_um&&_um[1]){try{_u=decodeURIComponent(_um[1].replace(/\\+/g,' '));}catch(_e){_u=_um[1];}}
      _ft={r:String(document.referrer||'').slice(0,2048),u:_u.slice(0,100)};
      window.sessionStorage.setItem('_alloro_ft',JSON.stringify(_ft));
    }
  }catch(_e){_ft=null;}`}
  // Badge text colour, picked from the real background behind the form so it
  // meets WCAG AA (4.5:1 for small text): soft grey when it passes, else black or white.
  function alloroBadgeColor(el){
    var bg=null;
    while(el&&el.nodeType===1){
      var c=window.getComputedStyle(el).backgroundColor||'';
      var m=c.match(/[0-9.]+/g);
      if(m&&m.length>=3&&(m.length<4||parseFloat(m[3])>=0.5)){bg=m;break;}
      el=el.parentElement;
    }
    if(!bg)return '#57534E';
    function lin(v){v=v/255;return v<=0.03928?v/12.92:Math.pow((v+0.055)/1.055,2.4);}
    var L=0.2126*lin(+bg[0])+0.7152*lin(+bg[1])+0.0722*lin(+bg[2]);
    if((L+0.05)/(0.0876+0.05)>=4.5)return '#57534E';
    if((0.6549+0.05)/(L+0.05)>=4.5)return '#D6D3D1';
    // Mid-tone background: plain black or white always clears 4.5:1.
    return (L+0.05)/0.05>=1.05/(L+0.05)?'#000000':'#FFFFFF';
  }
  // The message a refused sender sees under a members-only form: sign in (with a link back to this
  // page), or this membership does not include the form. Words match the app's refusals.
  function alloroMembersNote(form,kind){
    var note=form.querySelector('[data-alloro-members-note]');
    if(!note){note=document.createElement('p');note.setAttribute('data-alloro-members-note','');note.setAttribute('role','status');note.style.cssText='margin-top:8px;font-size:14px;line-height:1.5;';form.appendChild(note);}
    while(note.firstChild){note.removeChild(note.firstChild);}
    if(kind==='forbidden'){note.textContent='${MEMBER_FORM_FORBIDDEN_MESSAGE}';return;}
    note.appendChild(document.createTextNode('${MEMBER_FORM_SIGN_IN_MESSAGE} '));
    var a=document.createElement('a');
    a.href='${MEMBER_LOGIN_PATH}?next='+encodeURIComponent(window.location.pathname);
    a.textContent='Sign in';a.style.textDecoration='underline';
    note.appendChild(a);
  }
  // A plain message under the form, in the same place as the members note: why the photos were not sent.
  function alloroFormNote(form,text){
    var note=form.querySelector('[data-alloro-form-note]');
    if(!note){note=document.createElement('p');note.setAttribute('data-alloro-form-note','');note.setAttribute('role','alert');note.style.cssText='margin-top:8px;font-size:14px;line-height:1.5;color:#b91c1c;';form.appendChild(note);}
    note.textContent=text;
  }
  document.addEventListener('DOMContentLoaded',function(){
    var API='${apiBase}';
    var PID='${projectId}';
    var forms=document.querySelectorAll('form:not([data-alloro-ignore])${guardianNonce ? '[' + FORM_MEMBERS_ONLY_ATTRIBUTE + '="true"]' : ''}');
    forms.forEach(function(form){
      var hp=document.createElement('input');
      hp.type='text';hp.name='website_url';hp.tabIndex=-1;hp.autocomplete='off';
      hp.setAttribute('aria-hidden','true');
      hp.style.cssText='position:absolute;left:-9999px;opacity:0;height:0;width:0;overflow:hidden;';
      form.appendChild(hp);
      ${guardianNonce ? '' : `var badge=document.createElement('a');
      badge.href='https://www.alloro.com/alloro-protect';
      badge.target='_blank';badge.rel='noopener noreferrer';
      badge.style.cssText='display:flex;align-items:center;justify-content:center;gap:4px;margin-top:8px;text-decoration:none;';
      var dColor=alloroBadgeColor(form.parentNode);
      badge.onmouseenter=function(){lbl.style.textDecoration='underline';};
      badge.onmouseleave=function(){lbl.style.textDecoration='none';};
      badge.onfocus=badge.onmouseenter;badge.onblur=badge.onmouseleave;
      var svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
      svg.setAttribute('width','12');svg.setAttribute('height','12');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('fill','none');svg.setAttribute('aria-hidden','true');
      var path=document.createElementNS('http://www.w3.org/2000/svg','path');
      path.setAttribute('d','M12 2l7 4v5c0 5.25-3.5 10-7 12-3.5-2-7-6.75-7-12V6l7-4z');path.style.fill=dColor;
      svg.appendChild(path);
      var lbl=document.createElement('span');
      lbl.textContent='Powered by Alloro\\u00ae Protect';
      lbl.style.cssText='font-size:12px;line-height:1.4;color:'+dColor+';font-family:system-ui,sans-serif;text-underline-offset:2px;';
      badge.appendChild(svg);badge.appendChild(lbl);
      form.parentNode.insertBefore(badge,form.nextSibling);`}
      // The drawn photo picker (form photo uploads, Rev 2): the browser's own file control is hidden, so this
      // writes the chosen names beside 'Add photos' and rings the picker box while the input has keyboard focus.
      form.querySelectorAll('[data-file-picker]').forEach(function(pick){
        var fi=pick.querySelector('input[type="file"]');var names=pick.querySelector('[data-file-names]');
        if(!fi||!names)return;
        var empty=names.textContent;
        var show=function(){var n=fi.files?fi.files.length:0;names.textContent=n===0?empty:(n===1?fi.files[0].name:n+' photos chosen');};
        var ring=function(on){pick.style.outline=on?'3px solid currentColor':'';pick.style.outlineOffset=on?'2px':'';};
        fi.addEventListener('change',show);
        form.addEventListener('reset',function(){setTimeout(show,0);});
        fi.addEventListener('focus',function(){var kb=true;try{kb=fi.matches(':focus-visible');}catch(_e){}ring(kb);});
        fi.addEventListener('blur',function(){ring(false);});
      });
      form.addEventListener('submit',function(e){
        e.preventDefault();
        var formName=form.getAttribute('data-form-name')||form.getAttribute('name')||'Contact Form';
        var formType=form.getAttribute('data-form-type')||'contact';
        var contents={};
        var files=[];
        var inputs=form.querySelectorAll('input,select,textarea');
        inputs.forEach(function(el){
          // Skip only our own spam trap. Drawn dropdowns and date pickers hide their real field
          // with tabIndex -1, so a tabIndex rule would drop the visitor's answer.
          if(el===hp||el.type==='submit'||el.type==='hidden'||el.type==='button')return;
          // A photo field sends its files, never its text value (the browser's fake path).
          if(el.type==='file'){if(el.files){for(var fi=0;fi<el.files.length;fi++){files.push(el.files[fi]);}}return;}
          var label=el.getAttribute('data-label')||el.getAttribute('name')||el.getAttribute('placeholder')||'';
          if(!label)return;
          if(el.type==='checkbox'){
            if(el.checked){
              contents[label]=contents[label]?contents[label]+', '+el.value:el.value;
            }
          }else if(el.type==='radio'){
            if(el.checked){
              contents[label]=el.value;
            }
          }else if(el.tagName==='SELECT'){
            var opt=el.options[el.selectedIndex];
            if(opt&&opt.value){
              contents[label]=opt.textContent.trim();
            }
          }else{
            var v=el.value.trim();
            if(v)contents[label]=v;
          }
        });
        var btn=form.querySelector('button[type="submit"],input[type="submit"]');
        var origText=btn?btn.textContent:'';
        // Photos over the limit, or photos on a members form (whose send path takes no files yet), are not
        // sent at all: the visitor sees why, and nothing reaches the app.
        var _big=false;for(var fj=0;fj<files.length;fj++){if(files[fj].size>${FORM_PHOTO_MAX_BYTES}){_big=true;}}
        if(files.length>${FORM_PHOTO_MAX_FILES}||_big){alloroFormNote(form,'${FORM_PHOTO_LIMIT_MESSAGE}');return;}
        if(files.length&&form.getAttribute('${FORM_MEMBERS_ONLY_ATTRIBUTE}')==='true'){alloroFormNote(form,'${FORM_PHOTO_MEMBERS_MESSAGE}');return;}
        if(btn){btn.disabled=true;btn.textContent='Sending...';}
        var payload={projectId:PID,formName:formName,formType:formType,contents:contents,_hp:hp.value,_ts:_ts,_jsc:_jsc};
        if(_ft&&_ft.r){payload.first_touch_referrer=_ft.r;}
        if(_ft&&_ft.u){payload.utm_source=_ft.u;}
        // The page the visitor sent this from (path only): the app saves it as form_submissions.page_path.
        payload.page_path=window.location.pathname;
        var _fid=form.getAttribute('data-form-id');if(_fid){payload.formId=_fid;}
        var _fvid=form.getAttribute('data-form-version-id');if(_fvid){payload.formVersionId=_fvid;}
        // A members-only form (marked by form.service.ts) goes through this site's own address with the
        // member's session cookie; the app checks the sender there. It carries no spam fields: the member is known.
        var _mo=form.getAttribute('${FORM_MEMBERS_ONLY_ATTRIBUTE}')==='true';
        var _url=API+'/api/websites/form-submission';
        if(_mo){
          _url='${MEMBER_FORM_SEND_PATH}';
          var _m={formId:_fid,formName:formName,formType:formType,contents:contents};
          if(_fvid){_m.formVersionId=_fvid;}
          if(payload.first_touch_referrer){_m.first_touch_referrer=payload.first_touch_referrer;}
          if(payload.utm_source){_m.utm_source=payload.utm_source;}
          payload=_m;
        }
        // A form with a chosen photo sends multipart: the answers as JSON in one contents field, each photo
        // under files, and the other fields as text. The browser sets the multipart header itself.
        // Every form without a photo sends JSON exactly as before.
        var _req={method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)};
        if(files.length){
          var _fd=new FormData();
          Object.keys(payload).forEach(function(k){_fd.append(k,k==='contents'?JSON.stringify(payload.contents):String(payload[k]));});
          files.forEach(function(f){_fd.append('files',f,f.name);});
          _req={method:'POST',body:_fd};
        }
        fetch(_url,_req)
        .then(function(r){
          if(r.ok)return r.json();
          // A refused sender gets a plain message instead of the error button. The public route also refuses
          // a members-only form when the page still carries the form from before it was limited.
          return r.json().catch(function(){return null;}).then(function(j){
            var c=j&&j.error&&j.error.code;
            if(r.status===401||c==='FORM_MEMBERS_ONLY')throw {alloroMembers:'signin'};
            if(c==='SITE_MEMBERS_FORM_FORBIDDEN')throw {alloroMembers:'forbidden'};
            // A refused photo (too large, too many, not a photo): the app's own words, under the form.
            if(c==='FORM_FILE_TOO_LARGE'||c==='FORM_TOO_MANY_FILES'||c==='FORM_FILE_TYPE_NOT_ALLOWED'||c==='FORM_UPLOAD_INVALID'){
              throw {alloroNote:String(j.error.message||'${FORM_PHOTO_LIMIT_MESSAGE}')};
            }
            throw new Error('fail');
          });
        })
        .then(function(){
          var _dest=formType==='newsletter'?'/newsletter-success':'/success';
          var _sp=form.getAttribute('data-success-path');
          if(_sp&&typeof URL==='function'){try{var _u=new URL(_sp,window.location.origin);if(_u.origin===window.location.origin){_dest=_u.pathname+_u.search+_u.hash;}}catch(_e){}}
          window.location.href=_dest;
        })
        .catch(function(err){
          if(err&&err.alloroMembers){
            if(btn){btn.disabled=false;btn.textContent=origText;}
            alloroMembersNote(form,err.alloroMembers);
            return;
          }
          if(err&&err.alloroNote){
            if(btn){btn.disabled=false;btn.textContent=origText;}
            alloroFormNote(form,err.alloroNote);
            return;
          }
          if(btn){btn.textContent='Error \\u2014 Try Again';btn.style.backgroundColor='#dc2626';}
          setTimeout(function(){if(btn){btn.disabled=false;btn.textContent=origText;btn.style.backgroundColor='';}},3000);
        });
      });
    });
  });
})();
</script>`;
}

/**
 * Unwrap sections whether stored as Section[] or { sections: Section[] }.
 * N8N writes directly to the DB with the wrapped format; our API writes the bare array.
 */
export function normalizeSections(raw: unknown): Section[] {
  if (Array.isArray(raw)) return raw;
  if (
    raw &&
    typeof raw === 'object' &&
    'sections' in raw &&
    Array.isArray((raw as { sections: unknown }).sections)
  ) {
    return (raw as { sections: Section[] }).sections;
  }
  return [];
}

/**
 * Inject code snippets into HTML at specified locations
 */
function injectCodeSnippets(
  html: string,
  snippets: any[],
  currentPageId?: string
): string {
  // 1. Filter enabled snippets
  const enabled = snippets.filter((s) => s.is_enabled);

  // 2. Filter by page targeting
  const targeted = enabled.filter((s) => {
    if (!s.page_ids || s.page_ids.length === 0) return true; // All pages
    if (!currentPageId) return true; // Show all in preview
    return s.page_ids.includes(currentPageId);
  });

  // 3. Group by location and sort by order_index
  const byLocation = {
    head_start: targeted
      .filter((s) => s.location === 'head_start')
      .sort((a, b) => a.order_index - b.order_index),
    head_end: targeted
      .filter((s) => s.location === 'head_end')
      .sort((a, b) => a.order_index - b.order_index),
    body_start: targeted
      .filter((s) => s.location === 'body_start')
      .sort((a, b) => a.order_index - b.order_index),
    body_end: targeted
      .filter((s) => s.location === 'body_end')
      .sort((a, b) => a.order_index - b.order_index),
  };

  // 4. Inject at each location
  let result = html;

  if (byLocation.head_start.length > 0) {
    const code = byLocation.head_start.map((s) => s.code).join('\n');
    result = result.replace(/<head>/i, (m) => `${m}\n${code}`);
  }

  if (byLocation.head_end.length > 0) {
    const code = byLocation.head_end.map((s) => s.code).join('\n');
    result = result.replace(/<\/head>/i, (m) => `${code}\n${m}`);
  }

  if (byLocation.body_start.length > 0) {
    const code = byLocation.body_start.map((s) => s.code).join('\n');
    result = result.replace(/<body([^>]*)>/i, (m) => `${m}\n${code}`);
  }

  if (byLocation.body_end.length > 0) {
    const code = byLocation.body_end.map((s) => s.code).join('\n');
    result = result.replace(/<\/body>/i, (m) => `${code}\n${m}`);
  }

  return result;
}

/**
 * Strip honeypot inputs and "Powered by Alloro Protect" badges that were
 * accidentally baked into section content by the N8N headless rendering
 * pipeline. The form script adds these at runtime — they should never be
 * persisted in section HTML.
 */
function stripFormArtifacts(html: string): string {
  return html
    .replace(/<input[^>]*name="website_url"[^>]*tabindex="-1"[^>]*>/gi, '')
    .replace(/<a[^>]*href="https:\/\/(?:www\.)?(?:getalloro|alloro)\.com\/alloro-protect"[^>]*>[\s\S]*?<\/a>/gi, '');
}

/**
 * Check if an HTML string's root element has data-alloro-hidden="true".
 */
function isHiddenElement(html: string): boolean {
  const openTagMatch = html.match(/^[\s]*<[^>]+>/);
  if (!openTagMatch) return false;
  return /data-alloro-hidden\s*=\s*["']true["']/.test(openTagMatch[0]);
}

/**
 * Remove any nested elements that have data-alloro-hidden="true" from an HTML string.
 * Uses a non-greedy regex that matches the opening tag through the corresponding
 * closing tag. Works reliably for alloro-tpl component wrappers which don't
 * nest other alloro-tpl elements inside them.
 */
function stripHiddenElements(html: string): string {
  // Match elements whose opening tag contains data-alloro-hidden="true".
  // Pattern: <tagname ...data-alloro-hidden="true"...>...content...</tagname>
  // We capture the tag name so we can match its closing tag.
  return html.replace(
    /<(\w+)\b[^>]*\bdata-alloro-hidden\s*=\s*["']true["'][^>]*>[\s\S]*?<\/\1>/g,
    ''
  );
}

/**
 * Assemble a full HTML page from project wrapper/header/footer and page sections.
 *
 * wrapper.replace('{{slot}}', header + sections + footer)
 *
 * @param codeSnippets – optional code snippets to inject
 * @param currentPageId – optional page ID for snippet targeting
 */
export function renderPage(
  wrapper: string,
  header: string,
  footer: string,
  sections: Section[],
  codeSnippets?: any[],
  currentPageId?: string,
  projectId?: string,
  apiBaseUrl?: string,
  guardian?: { formNonce?: string }
): string {
  const visibleSections = sections.filter(
    (s) => !isHiddenElement(s.content)
  );
  const firstScreen = isFirstScreenLoadingEnabled();
  const sectionHtml = visibleSections.map((s) => stripFormArtifacts(stripHiddenElements(s.content)));
  const heroUrl = firstScreen && sectionHtml.length ? firstBackgroundUrl(sectionHtml[0]) : null;
  const mainContent = (firstScreen
    ? sectionHtml.map((html, i) => (i === 0 ? prioritizeFirstImage(html) : lazyLoadImages(html)))
    : sectionHtml
  ).join('\n');
  const cleanHeader = stripFormArtifacts(stripHiddenElements(header));
  const strippedFooter = stripFormArtifacts(stripHiddenElements(footer));
  const cleanFooter = firstScreen ? lazyLoadImages(strippedFooter) : strippedFooter;
  const pageContent = [
    cleanHeader,
    guardian && !/<main[\s>]/i.test(wrapper) && !/<main[\s>]/i.test(mainContent)
      ? '<main>' + mainContent + '</main>' : mainContent,
    guardian ? '' : withAlloroCredit(cleanFooter, [cleanHeader, mainContent, cleanFooter].join('\n'), projectId),
  ].join('\n');

  if (!wrapper.includes('{{slot}}')) {
    return [
      '<!doctype html><html><head><meta charset="UTF-8"></head><body>',
      '<div style="max-width:600px;margin:80px auto;font-family:system-ui;text-align:center">',
      '<h1 style="font-size:1.5rem;color:#991b1b">Configuration Error</h1>',
      '<p style="color:#6b7280;margin-top:12px">The site wrapper is missing the <code>{{slot}}</code> placeholder. Page content cannot be rendered.</p>',
      '</div></body></html>',
    ].join('\n');
  }

  // Blank projects use only the slot; supply the document needed by existing
  // metadata, snippet and form-script injection. Configured layouts stay intact.
  const documentWrapper = wrapper.trim() === '{{slot}}'
    ? '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body>{{slot}}</body></html>'
    : wrapper;
  // Strip any baked-in form handler scripts from the wrapper before assembly
  const cleanWrapper = documentWrapper.replace(
    /<script data-alloro-form-handler>[\s\S]*?<\/script>/gi,
    ''
  );
  // A function, not a string: a string replacement reads $$, $& and $' in page
  // or post text as patterns, so "$$" would render as "$".
  let finalHtml = cleanWrapper.replace('{{slot}}', () => pageContent);

  // Inject code snippets
  if (codeSnippets && codeSnippets.length > 0) {
    finalHtml = injectCodeSnippets(finalHtml, codeSnippets, currentPageId);
  }

  // Inject default form submission handler on all pages
  // The renderer is the sole authority for this script — any baked-in copies
  // were already stripped from the wrapper and section content above.
  if (projectId && apiBaseUrl && (!guardian || guardian.formNonce)) {
    const formScript = buildFormScript(projectId, apiBaseUrl, guardian?.formNonce);
    finalHtml = finalHtml.replace(/<\/body>/i, (m) => `${formScript}\n${m}`);
  }

  finalHtml = injectHeroPreload(finalHtml, heroUrl);

  return finalHtml;
}

// =====================================================================
// SEO META TAG INJECTION
// =====================================================================

/**
 * Replace an existing meta tag or inject a new one before </head>.
 * Uses case-insensitive matching.
 *
 * @param html - Full HTML string
 * @param attr - The attribute to match (e.g., 'name="description"' or 'property="og:title"')
 * @param fullTag - The full replacement tag (e.g., '<meta name="description" content="...">')
 */
function replaceOrInjectMeta(html: string, attr: string, fullTag: string): string {
  // Escaped owner text can still contain $ replacement patterns; splice it literally.
  // Build regex to find existing tag with this attribute
  const escapedAttr = attr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const existingRegex = new RegExp(`<meta\\s+[^>]*${escapedAttr}[^>]*/?>`, 'i');

  if (existingRegex.test(html)) {
    return html.replace(existingRegex, () => fullTag);
  }

  // Inject before </head>
  return html.replace(/<\/head>/i, () => `${fullTag}\n</head>`);
}

/**
 * Replace an existing <link> tag or inject a new one before </head>.
 */
function replaceOrInjectLink(html: string, relAttr: string, fullTag: string): string {
  const escapedAttr = relAttr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const existingRegex = new RegExp(`<link\\s+[^>]*${escapedAttr}[^>]*/?>`, 'i');

  if (existingRegex.test(html)) {
    return html.replace(existingRegex, () => fullTag);
  }

  return html.replace(/<\/head>/i, () => `${fullTag}\n</head>`);
}

/**
 * Escape a string for safe use in HTML attribute values.
 */
function escapeAttr(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Serialize a JSON-LD object for an inline <script> element.
 *
 * JSON.stringify leaves `<`, `>` and `&` raw, so a stored value could end the
 * script element early. These characters only ever occur inside JSON strings,
 * so swapping them for \u escapes keeps the text inert in HTML while parsing
 * back to the identical JSON. U+2028/U+2029 are escaped for parsers that treat
 * them as line breaks.
 */
export function serializeJsonLd(schema: unknown): string {
  return JSON.stringify(schema)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/** Where a page/post is actually being served — drives canonical/og:url self-derivation. */
export interface ServingContext {
  /** The project's primary public host (custom domain, or generated hostname + .sites.getalloro.com). */
  host: string;
  /** The entity's real serving path (page path, or /{post_type.slug}/{post.slug}). */
  path: string;
}

function normalizeComparablePath(p: string): string {
  const trimmed = (p || '').trim();
  if (!trimmed) return '/';
  const withSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return withSlash.length > 1 ? withSlash.replace(/\/+$/, '') : withSlash;
}

/**
 * The canonical URL this render declares: always the self-referencing absolute
 * URL on the site's one canonical host (primaryPublicHost) + real serving
 * path. The stored seo_data.canonical_url is intentionally ignored — it was
 * the source of every canonical defect (fabricated paths, wrong hosts, and a
 * relative/absolute format mix left by the 2026-07-02 data repairs). Deriving
 * it here makes canonical/og:url uniform site-wide and consistent with the
 * host-unification redirect, the sitemap, and robots (all share
 * primaryPublicHost).
 */
function resolveCanonical(_stored: unknown, serving: ServingContext): string {
  return `https://${serving.host}${normalizeComparablePath(serving.path)}`;
}

/**
 * Inject page-level SEO meta tags into assembled HTML.
 *
 * Smart duplicate handling:
 * - If a matching tag already exists in the wrapper → replace it
 * - If not → inject before </head>
 * - Never duplicates
 *
 * When a ServingContext is provided, canonical + og:url are ALWAYS emitted —
 * self-derived from the serving URL when the stored value is absent or junk —
 * even when seoData itself is null (previously, entities with no seo_data
 * shipped with no canonical at all, and stored junk was emitted verbatim).
 */
export function injectSeoMeta(
  html: string,
  seoData: SeoData | null,
  serving?: ServingContext
): string {
  if (!seoData && !serving) return html;

  let result = html;

  if (serving) {
    const canonical = resolveCanonical(seoData?.canonical_url, serving);
    result = replaceOrInjectLink(
      result,
      'rel="canonical"',
      `<link rel="canonical" href="${escapeAttr(canonical)}">`
    );
    result = replaceOrInjectMeta(
      result,
      'property="og:url"',
      `<meta property="og:url" content="${escapeAttr(canonical)}">`
    );
  }

  if (!seoData) return result;

  // 1. Title tag
  if (seoData.meta_title) {
    const escapedTitle = escapeAttr(seoData.meta_title);
    const titleRegex = /<title>[^<]*<\/title>/i;
    if (titleRegex.test(result)) {
      result = result.replace(titleRegex, () => `<title>${escapedTitle}</title>`);
    } else {
      result = result.replace(/<\/head>/i, () => `<title>${escapedTitle}</title>\n</head>`);
    }
  }

  // 2. Meta description
  if (seoData.meta_description) {
    result = replaceOrInjectMeta(
      result,
      'name="description"',
      `<meta name="description" content="${escapeAttr(seoData.meta_description)}">`
    );
  }

  // 3. Canonical URL — legacy verbatim emit, only for callers with no
  // ServingContext (all live render paths pass one; the self-derived
  // canonical above already handled it and must not be overwritten).
  if (!serving && seoData.canonical_url) {
    result = replaceOrInjectLink(
      result,
      'rel="canonical"',
      `<link rel="canonical" href="${escapeAttr(seoData.canonical_url)}">`
    );
  }

  // 4. Robots directive
  if (seoData.robots) {
    result = replaceOrInjectMeta(
      result,
      'name="robots"',
      `<meta name="robots" content="${escapeAttr(seoData.robots)}">`
    );
  }

  // 5. Max image preview (appended to robots or as separate tag)
  if (seoData.max_image_preview) {
    result = replaceOrInjectMeta(
      result,
      'name="robots" content="max-image-preview',
      `<meta name="robots" content="max-image-preview:${escapeAttr(seoData.max_image_preview)}">`
    );
  }

  // 6. Open Graph tags
  if (seoData.og_title) {
    result = replaceOrInjectMeta(
      result,
      'property="og:title"',
      `<meta property="og:title" content="${escapeAttr(seoData.og_title)}">`
    );
  }

  if (seoData.og_description) {
    result = replaceOrInjectMeta(
      result,
      'property="og:description"',
      `<meta property="og:description" content="${escapeAttr(seoData.og_description)}">`
    );
  }

  if (seoData.og_image) {
    result = replaceOrInjectMeta(
      result,
      'property="og:image"',
      `<meta property="og:image" content="${escapeAttr(seoData.og_image)}">`
    );
  }

  if (seoData.og_type) {
    result = replaceOrInjectMeta(
      result,
      'property="og:type"',
      `<meta property="og:type" content="${escapeAttr(seoData.og_type)}">`
    );
  }

  // 7. OG URL (matches canonical) — legacy verbatim emit, only when no
  // ServingContext (see canonical note above).
  if (!serving && seoData.canonical_url) {
    result = replaceOrInjectMeta(
      result,
      'property="og:url"',
      `<meta property="og:url" content="${escapeAttr(seoData.canonical_url)}">`
    );
  }

  // 8. JSON-LD schema blocks — inject before </head>
  if (seoData.schema_json && Array.isArray(seoData.schema_json) && seoData.schema_json.length > 0) {
    const schemas = serving
      ? schemaForServing(seoData.schema_json, serving.host)
      : seoData.schema_json;
    const schemaBlocks = schemas
      .map((schema) => `<script type="application/ld+json">${serializeJsonLd(schema)}</script>`)
      .join('\n');
    // Replacer function: `$` sequences in schema values must render literally.
    result = result.replace(/<\/head>/i, () => `${schemaBlocks}\n</head>`);
  }

  return result;
}
