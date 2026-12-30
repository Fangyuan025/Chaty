import { useEffect, useMemo, useRef, useState } from "react";
import { useDialogFocus, useEsc } from "../lib/focus";
import { imeEnter } from "../lib/ime";
import { focusBoxText } from "../lib/composerBox";
import { createPortal } from "react-dom";
import { useI18n } from "../lib/i18n";
import { useConfirm } from "./ConfirmModal";
import { Icon } from "./Icon";
import { STORAGE_SHIM } from "./Markdown";
import { IconDownload, IconSendUp, IconStop } from "./icons";
import { BusyNote } from "./BusyNote";
import { Exit } from "./Exit";
import { annotate, buildFixPayload, highlightLines, INSPECT_SHIM, instrumentHtml, precheckScripts } from "../lib/canvasSource";
import { diffLines } from "../lib/diff";
import { buildScanView } from "../lib/canvasStream";

export interface CanvasVersion {
  html: string;
  /** Short label for the version list (e.g. "初始" / "修改：…" / "修复：…"). */
  note: string;
}

/** A runtime error reported from inside the sandboxed preview. */
interface CanvasError {
  kind: string;
  message: string;
  detail: string;
}

/**
 * srcdoc/null-origin compatibility shim: APIs that work on a normally-served
 * page but THROW inside a sandboxed srcdoc frame (SecurityError and friends).
 * A page that runs fine in the user's browser must not error here. Installed
 * before any page script; every shim is best-effort.
 */
const COMPAT_SHIM = `<script>(function(){
  try { // history API throws on about:srcdoc
    var hp = history.pushState.bind(history), hr = history.replaceState.bind(history);
    history.pushState = function(){ try { return hp.apply(null, arguments); } catch(_){} };
    history.replaceState = function(){ try { return hr.apply(null, arguments); } catch(_){} };
  } catch(_){}
  try { // cookies throw in sandboxed docs — in-memory jar
    var jar = '';
    Object.defineProperty(document, 'cookie', {
      get: function(){ return jar; },
      set: function(v){ try { var kv = String(v).split(';')[0]; if (kv && kv.indexOf('=') > 0) {
        var k = kv.split('=')[0].trim(); var parts = jar ? jar.split('; ') : [];
        parts = parts.filter(function(p){ return p.split('=')[0] !== k; });
        parts.push(kv.trim()); jar = parts.join('; ');
      } } catch(_){} return true; },
      configurable: true
    });
  } catch(_){}
  try { // clipboard rejects on null origin — succeed quietly
    if (!navigator.clipboard) {
      Object.defineProperty(navigator, 'clipboard', { value: {
        writeText: function(){ return Promise.resolve(); },
        readText: function(){ return Promise.resolve(''); }
      }, configurable: true });
    } else if (navigator.clipboard.writeText) {
      var wt = navigator.clipboard.writeText.bind(navigator.clipboard);
      try { navigator.clipboard.writeText = function(t){ return wt(t).catch(function(){}); }; } catch(_){}
    }
  } catch(_){}
})();</script>`;

/**
 * Console capture: mirrors every console call, uncaught error and rejection
 * up to the Canvas so the code pane's Console tab shows the CURRENT version's
 * output. Capped; strings truncated.
 */
const CONSOLE_SHIM = `<script>(function(){
  // Budget by UNIQUE lines, not total sends: a broken interval repeating one
  // error must not exhaust the pipe and silence later, different errors.
  // Repeats still post (the panel folds them into a ×N badge) up to 50.
  var uniq = 0; var seenN = {};
  // DevTools-grade argument rendering: Errors show their (line-fixed) stack,
  // DOM nodes a readable tag, undefined/null/functions their real names —
  // JSON.stringify alone turned console.error(new Error(...)) into "{}".
  function fmt(a){
    try {
      if (a === undefined) return 'undefined';
      if (a === null) return 'null';
      if (typeof a === 'string') return a;
      if (typeof a === 'function' || typeof a === 'symbol') return String(a);
      if (a && (a instanceof Error || (a.stack && a.message !== undefined))) {
        var head = (a.name || 'Error') + (a.message ? ': ' + a.message : '');
        var st = a.stack ? String(a.stack) : '';
        if (st.indexOf(head) === 0) return ufix(st);
        return head + (st ? '\\n' + ufix(st) : '');
      }
      if (a && a.nodeType === 1 && a.tagName) return '<' + String(a.tagName).toLowerCase() + (a.id ? '#' + a.id : '') + '>';
      var j; try { j = JSON.stringify(a); } catch(_) { return String(a); }
      return j === undefined ? String(a) : j;
    } catch(_) { return '[unserializable]'; }
  }
  function send(level, args, fault){
    var text = '';
    try { text = Array.prototype.map.call(args, fmt).join(' '); } catch(_) { text = '[unserializable]'; }
    // Caller location, like devtools shows for every console line. Fault
    // paths (uncaught errors) carry their own location already.
    if (!fault) {
      try {
        var K = window.__CV_LINEOFF || 0;
        var st = String(new Error().stack || '').split('\\n');
        for (var i = 0; i < st.length; i++) {
          var mm = /about:srcdoc:(\\d+)/.exec(st[i]);
          if (mm && +mm[1] > K) { text += ' @canvas:' + (+mm[1] - K); break; }
        }
      } catch(_){}
    }
    text = String(text).slice(0, level === 'error' ? 2000 : 600);
    var key = level + '|' + text;
    var n = seenN[key] || 0;
    if (n === 0 && uniq >= 300) return;
    if (n >= 50) return;
    if (n === 0) uniq++;
    seenN[key] = n + 1;
    try { parent.postMessage({ __chatyCvConsole: { level: level, text: text, nonce: window.__CV_NONCE || '', fault: !!fault } }, '*'); } catch(_){}
  }
  ['log','info','warn','error','debug'].forEach(function(l){
    var orig = console[l] && console[l].bind(console);
    console[l] = function(){ send(l === 'info' || l === 'debug' ? 'log' : l, arguments); if (orig) orig.apply(null, arguments); };
  });
  function ufix(s){
    var K = window.__CV_LINEOFF || 0;
    return String(s).split('\\n').filter(function(l){ return l.indexOf('__cvGuard') < 0; }).join('\\n')
      .replace(/about:srcdoc:(\\d+)/g, function(_, n){ n = +n; return n > K ? 'canvas:' + (n - K) : 'canvas:eval'; });
  }
  window.addEventListener('error', function(e){
    if (e && e.target && (e.target.src || e.target.href)) send('error', ['Failed to load resource: ' + (e.target.src || e.target.href)], true);
    else if (e && e.message) {
      // The trap shim replays caught errors as detailed synthetic events
      // (filename 'canvas') — drop the browser's own follow-up for the same
      // throw: the anonymized "Script error." (WebKit) or the duplicate
      // detailed event (Chromium/WebView2).
      var fresh = Date.now() - (window.__CV_TRAP_AT || 0) < 200;
      if (fresh && e.filename !== 'canvas' && (/^Script error/.test(e.message) || (window.__CV_TRAP_MSG && String(e.message).indexOf(window.__CV_TRAP_MSG) >= 0))) return;
      var K = window.__CV_LINEOFF || 0, ln = e.lineno || 0;
      var srcdocFile = String(e.filename || '').indexOf('srcdoc') >= 0;
      if (srcdocFile && ln > K) ln -= K;
      var fname = e.filename && !srcdocFile ? e.filename : 'canvas';
      var loc = ln ? ' (' + fname + ':' + ln + ')' : '';
      send('error', [e.message + loc + (e.error && e.error.stack ? '\\n' + ufix(e.error.stack) : '')], true);
    }
  }, true);
  window.addEventListener('unhandledrejection', function(e){
    var r = e && e.reason;
    send('error', ['Unhandled rejection: ' + ((r && r.message) || String(r)) + (r && r.stack ? '\\n' + ufix(r.stack) : '')], true);
  });
})();</script>`;

/**
 * Capture-shim injected into the preview iframe: forwards uncaught errors,
 * resource-load failures and unhandled rejections to the parent (Canvas) via
 * postMessage. Self-dedups so a render loop can't spam the same error.
 */
const ERROR_SHIM = `<script>(function(){
  var seen = {};
  function send(kind, msg, detail){
    var sig = kind + '|' + msg + '|' + (detail||'');
    if (seen[sig]) return; seen[sig] = 1;
    try { parent.postMessage({ __chatyCanvasError: { kind: kind, message: String(msg).slice(0,1000), detail: String(detail||'').slice(0,2000), nonce: window.__CV_NONCE || '' } }, '*'); } catch(_){}
  }
  function ufix(s){
    var K = window.__CV_LINEOFF || 0;
    return String(s).split('\\n').filter(function(l){ return l.indexOf('__cvGuard') < 0; }).join('\\n')
      .replace(/about:srcdoc:(\\d+)/g, function(_, n){ n = +n; return n > K ? 'canvas:' + (n - K) : 'canvas:eval'; });
  }
  window.addEventListener('error', function(e){
    if (e && e.target && (e.target.src || e.target.href)) {
      send('resource', 'Failed to load ' + (e.target.src || e.target.href), e.target.tagName);
    } else if (e && e.message) {
      // Same duplicate-drop as the console shim: the trap shim already
      // replayed this throw as a detailed synthetic event.
      var fresh = Date.now() - (window.__CV_TRAP_AT || 0) < 200;
      if (fresh && e.filename !== 'canvas' && (/^Script error/.test(e.message) || (window.__CV_TRAP_MSG && String(e.message).indexOf(window.__CV_TRAP_MSG) >= 0))) return;
      var K = window.__CV_LINEOFF || 0, ln = e.lineno || 0;
      var srcdocFile = String(e.filename || '').indexOf('srcdoc') >= 0;
      if (srcdocFile && ln > K) ln -= K;
      var fname = e.filename && !srcdocFile ? e.filename : 'canvas';
      send('error', e.message, fname + ':' + ln + ':' + (e.colno||0) + (e.error && e.error.stack ? '\\n' + ufix(e.error.stack) : ''));
    }
  }, true);
  window.addEventListener('unhandledrejection', function(e){
    var r = e && e.reason;
    send('promise', (r && r.message) ? r.message : String(r), (r && r.stack) ? ufix(r.stack) : '');
  });
})();</script>`;

/**
 * Async-entry error trap. WebKit anonymizes every uncaught error inside the
 * sandboxed null-origin srcdoc frame to "Script error." — no line, no stack.
 * Same-realm CAUGHT errors keep everything, so the big async entry points
 * (timers, rAF, microtasks, event listeners — where interaction bugs live)
 * run through a guard that catches, replays the error as a DETAILED
 * synthetic ErrorEvent (picked up by the console/error shims above, lines
 * already in user-source space), then rethrows so page semantics don't
 * change. Residual: top-level synchronous throws and inline on*= attribute
 * handlers stay anonymized — the digest note covers them.
 */
const TRAP_SHIM = `<script>(function(){
  var wraps = typeof WeakMap === 'function' ? new WeakMap() : null;
  function fixline(n){ var K = window.__CV_LINEOFF || 0; n = +n; return n > K ? n - K : 0; }
  function ufix(s){ return String(s).split('\\n').filter(function(l){ return l.indexOf('__cvGuard') < 0; }).join('\\n').replace(/about:srcdoc:(\\d+)/g, function(_, n){ var f = fixline(n); return f ? 'canvas:' + f : 'canvas:eval'; }); }
  function report(err){
    try {
      var st = err && err.stack ? String(err.stack) : '';
      var m = /about:srcdoc:(\\d+):(\\d+)/.exec(st);
      var ln = m ? fixline(m[1]) : 0, cn = m ? +m[2] : 0;
      if (st) { try { err.stack = ufix(st); } catch(_){} }
      window.__CV_TRAP_AT = Date.now();
      window.__CV_TRAP_MSG = (err && err.message) ? String(err.message)
        : (function(){ try { return (err && typeof err === 'object') ? JSON.stringify(err) : String(err); } catch(_) { return String(err); } })();
      window.dispatchEvent(new ErrorEvent('error', {
        message: window.__CV_TRAP_MSG,
        filename: 'canvas', lineno: ln, colno: cn, error: err
      }));
    } catch(_){}
  }
  function guard(fn){
    if (typeof fn !== 'function') return fn;
    if (wraps) { var w0 = wraps.get(fn); if (w0) return w0; }
    var w = function __cvGuard(){ try { return fn.apply(this, arguments); } catch(err){ report(err); throw err; } };
    try { w.__cvOrig = fn; } catch(_){}
    if (wraps) wraps.set(fn, w);
    return w;
  }
  function patch(obj, name){
    try {
      var orig = obj[name];
      if (!orig) return;
      obj[name] = function(){
        var a = Array.prototype.slice.call(arguments);
        if (typeof a[0] === 'function') a[0] = guard(a[0]);
        else if ((name === 'setTimeout' || name === 'setInterval') && typeof a[0] === 'string' && a[0] && a[0].indexOf('__cvReport') < 0)
          a[0] = 'try{' + a[0] + '}catch(__cvE){window.__cvReport&&window.__cvReport(__cvE);throw __cvE}';
        return orig.apply(this, a);
      };
    } catch(_){}
  }
  patch(window, 'setTimeout');
  patch(window, 'setInterval');
  patch(window, 'requestAnimationFrame');
  patch(window, 'queueMicrotask');
  patch(window, 'requestIdleCallback');
  try {
    var ET = window.EventTarget;
    var proto = ET && ET.prototype;
    if (proto) {
      var add = proto.addEventListener, rem = proto.removeEventListener;
      proto.addEventListener = function(type, fn, opts){ return add.call(this, type, guard(fn), opts); };
      proto.removeEventListener = function(type, fn, opts){
        var w = (wraps && typeof fn === 'function') ? (wraps.get(fn) || fn) : fn;
        return rem.call(this, type, w, opts);
      };
    }
  } catch(_){}
  // on-PROPERTY handlers (el.onclick = fn, xhr.onload = fn, ws.onmessage = fn)
  // are the other big async entry — wrap through the accessor pair so the
  // getter still hands back what the page assigned.
  function patchOnProps(proto){
    if (!proto) return;
    Object.getOwnPropertyNames(proto).forEach(function(name){
      if (name.slice(0, 2) !== 'on') return;
      var d;
      try { d = Object.getOwnPropertyDescriptor(proto, name); } catch(_) { return; }
      if (!d || !d.set || !d.configurable) return;
      try {
        Object.defineProperty(proto, name, {
          configurable: true, enumerable: d.enumerable,
          get: function(){ var v = d.get ? d.get.call(this) : undefined; return v && v.__cvOrig || v; },
          set: function(v){ d.set.call(this, guard(v)); }
        });
      } catch(_){}
    });
  }
  [
    window.HTMLElement && HTMLElement.prototype,
    window.HTMLMediaElement && HTMLMediaElement.prototype,
    window.Window && Window.prototype,
    window.Document && Document.prototype,
    window.XMLHttpRequest && XMLHttpRequest.prototype,
    window.WebSocket && WebSocket.prototype,
    window.FileReader && FileReader.prototype,
    window.Worker && Worker.prototype,
  ].forEach(function(p){ try { patchOnProps(p); } catch(_){} });
  patch(window.MediaQueryList && MediaQueryList.prototype, 'addListener');
  // Observer callbacks live outside every entry point above.
  ['MutationObserver', 'ResizeObserver', 'IntersectionObserver', 'PerformanceObserver'].forEach(function(n){
    try {
      var O = window[n];
      if (!O) return;
      var W = function(cb, opts){ return new O(guard(cb), opts); };
      W.prototype = O.prototype;
      window[n] = W;
    } catch(_){}
  });
  // Dynamically-injected inline handlers (setAttribute('onclick', …),
  // innerHTML with on*= attributes) compile in the muzzled world too — give
  // them the same in-attribute try/catch the static rewrite applies.
  var CATCH = 'catch(__cvE){window.__cvReport&&window.__cvReport(__cvE);throw __cvE}';
  function rewriteAttrs(v){
    try {
      var str = String(v);
      if (str.indexOf('on') < 0 || str.indexOf('<script') >= 0) return v;
      return str
        .replace(/(\\son[a-z]+\\s*=\\s*)"(?!try\\{)([^"]*)"/gi, function(_, pre, code){ return code.replace(/\\s/g, '') ? pre + '"try{' + code + '}' + CATCH + '"' : pre + '"' + code + '"'; })
        .replace(/(\\son[a-z]+\\s*=\\s*)'(?!try\\{)([^']*)'/gi, function(_, pre, code){ return code.replace(/\\s/g, '') ? pre + "'try{" + code + '}' + CATCH + "'" : pre + "'" + code + "'"; });
    } catch(_) { return v; }
  }
  try {
    var EP = window.Element && Element.prototype;
    if (EP && EP.setAttribute) {
      var setAttr = EP.setAttribute;
      EP.setAttribute = function(name, value){
        try {
          if (typeof name === 'string' && name.slice(0, 2).toLowerCase() === 'on' && typeof value === 'string' && value && value.indexOf('__cvReport') < 0)
            value = 'try{' + value + '}' + CATCH;
        } catch(_){}
        return setAttr.call(this, name, value);
      };
    }
    var ihd = EP && Object.getOwnPropertyDescriptor(EP, 'innerHTML');
    if (ihd && ihd.set && ihd.configurable) {
      Object.defineProperty(EP, 'innerHTML', {
        configurable: true, enumerable: ihd.enumerable, get: ihd.get,
        set: function(v){ ihd.set.call(this, rewriteAttrs(v)); }
      });
    }
    if (EP && EP.insertAdjacentHTML) {
      var iah = EP.insertAdjacentHTML;
      EP.insertAdjacentHTML = function(pos, v){ return iah.call(this, pos, rewriteAttrs(v)); };
    }
  } catch(_){}
  // The source instrumentation (script wrap + attribute rewrite) reports here.
  window.__cvReport = report;
})();</script>`;

/**
 * Navigation guard: an in-page anchor (`href="#x"`) navigates a sandboxed
 * srcdoc iframe to `about:srcdoc#x`, which WebKit renders as a blank page.
 * Intercept those clicks and smooth-scroll in JS instead so the page stays put.
 */
const NAV_GUARD = `<script>(function(){
  document.addEventListener('click', function(e){
    var a = e.target && e.target.closest && e.target.closest('a[href]');
    if (!a) return;
    var href = a.getAttribute('href') || '';
    if (href.charAt(0) !== '#' || href.length < 2) return;
    var id = href.slice(1), el = document.getElementById(id);
    if (!el) { try { el = document.querySelector(href); } catch(_){} }
    if (!el && document.getElementsByName) el = document.getElementsByName(id)[0];
    if (el) { e.preventDefault(); el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  }, true);
})()<\/script>`;

/**
 * In-page native-widget scheme (form controls, popups), inferred from what
 * the page renders. NOT the scrollbar fix it was originally written as:
 * WKWebView paints a sandboxed subframe's scrollbar by the TOP document's
 * color-scheme — probe-measured, nothing declared INSIDE the frame (static
 * or dynamic scheme, ::-webkit-scrollbar, scrollbar-color) moves it, which
 * is why the preview scrollbar stayed white through two fix rounds. The
 * scrollbar is now governed by the app root's `color-scheme` (App.css,
 * theme-matched). This shim still earns its keep for the page's own
 * controls; a page that declares its own color-scheme is left alone.
 */
/** Deterministic scrollbar paint. Native subframe scrollbars proved
 *  ungovernable across three rounds (page color-scheme, top-document scheme,
 *  stage backing — each fixed a probe and left the real window white), so the
 *  frame paints its OWN: track = the page's actual background, thumb =
 *  translucent ink picked by the page's brightness. Injected FIRST, so a page
 *  that styles its own scrollbars still wins. */
const SCROLLBAR_PAINT_SHIM = `<style id="__cv_sb">
::-webkit-scrollbar{width:10px;height:10px}
::-webkit-scrollbar-track{background:var(--cv-sb-track,transparent)}
::-webkit-scrollbar-thumb{background:var(--cv-sb-thumb,rgba(128,128,128,.45));border-radius:999px;border:3px solid transparent;background-clip:padding-box;min-height:36px}
::-webkit-scrollbar-button{display:none;width:0;height:0}
::-webkit-scrollbar-corner{background:var(--cv-sb-track,transparent)}
</style>`;

const SCROLL_SCHEME_SHIM = `<script>(function(){
  var inferred=false; // the scheme on <html> is this shim's, not the page's
  function bright(c){
    var m=/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?/.exec(c||'');
    if(!m) return null;
    if(m[4]!==undefined && parseFloat(m[4])===0) return null; // fully transparent
    return 0.299*+m[1]+0.587*+m[2]+0.114*+m[3];              // perceived brightness
  }
  function apply(){
    try{
      var de=document.documentElement, b=document.body; if(!b) return;
      // A page that declares its scheme keeps it, but is measured all the
      // same: left out, a dark one had a white stage and scrollbar track.
      if(!inferred){
        var declared=getComputedStyle(de).colorScheme;
        inferred = !declared || declared==='normal';
      }
      var bg=bright(getComputedStyle(b).backgroundColor);
      if(bg===null) bg=bright(getComputedStyle(de).backgroundColor);
      var dark;
      if(bg!==null) dark = bg < 110;
      else {                                                  // gradient/image bg:
        var t=bright(getComputedStyle(b).color);               // light text ⇒ dark page
        dark = t!==null && t > 128;
      }
      if(inferred) de.style.colorScheme = dark ? 'dark' : 'light';
      // Feed the deterministic scrollbar paint: track = the page's own
      // background, thumb = translucent ink for the page's brightness.
      var track=getComputedStyle(b).backgroundColor;
      if(!track||track==='rgba(0, 0, 0, 0)') track=getComputedStyle(de).backgroundColor;
      if(track&&track!=='rgba(0, 0, 0, 0)') de.style.setProperty('--cv-sb-track',track);
      de.style.setProperty('--cv-sb-thumb', dark?'rgba(255,255,255,.32)':'rgba(0,0,0,.35)');
      // The parent needs the verdict too: the stage behind the (transparent-
      // backed) frame flips dark behind dark pages.
      try{parent.postMessage({__chatyCvScheme:dark?'dark':'light',nonce:window.__CV_NONCE},'*');}catch(_){}
    }catch(_){}
  }
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',apply); else apply();
  setTimeout(apply,300); // late CSS (webfonts, async styles) can flip the verdict
})()<\/script>`;

/** Inject the shims right after <head> so they install before page scripts. */
/** Every inline shim, exported for the syntax-gate regression test: a bad
 *  template escape ('\n' becoming a REAL newline inside a shim's quoted
 *  string) once killed the console+error shims wholesale — a SyntaxError in
 *  generated code is invisible until nothing reports errors anymore. */
export const PREVIEW_SHIMS: Record<string, string> = {
  COMPAT_SHIM,
  CONSOLE_SHIM,
  ERROR_SHIM,
  TRAP_SHIM,
  NAV_GUARD,
  INSPECT_SHIM,
  SCROLL_SCHEME_SHIM,
  SCROLLBAR_PAINT_SHIM,
};

/** One console line as the panel stores it. */
export interface ConsoleEntry {
  level: string;
  text: string;
  nonce?: string;
  fault?: boolean;
  /** How many times this exact (level,text) line arrived — devtools-style
   *  duplicate folding. Absent means 1. */
  count?: number;
}

/** Chrome-style duplicate folding: a repeated (level,text) line bumps the
 *  existing entry's counter instead of appending — a broken button clicked
 *  ten times must not bury the rest of the console. */
export function foldConsoleEntry(prev: ConsoleEntry[], entry: ConsoleEntry, cap = 300): ConsoleEntry[] {
  const i = prev.findIndex((c) => c.level === entry.level && c.text === entry.text);
  if (i !== -1) {
    const next = prev.slice();
    next[i] = { ...next[i], count: (next[i].count ?? 1) + 1 };
    return next;
  }
  return prev.length >= cap ? prev : [...prev, entry];
}

export function withShims(html: string, nonce: string): string {
  // The nonce ties every message from this document generation to the
  // srcDoc that produced it: WKWebView can start reparsing (and posting
  // errors) BEFORE React's post-commit clear effect runs, so a timing-based
  // clear silently ate early errors — generation filtering is order-proof.
  // STORAGE_SHIM must live in THIS block too: injecting it separately (the
  // old withStorageShim wrapper) put its newlines outside __CV_LINEOFF and
  // every reported error line drifted by its height — the owner's 4-line
  // repro reported canvas:16.
  let shims =
    `<script>window.__CV_NONCE=${JSON.stringify(nonce)};window.__CV_LINEOFF=0;</script>` +
    STORAGE_SHIM + SCROLLBAR_PAINT_SHIM +
    COMPAT_SHIM + CONSOLE_SHIM + ERROR_SHIM + TRAP_SHIM + NAV_GUARD + INSPECT_SHIM + SCROLL_SCHEME_SHIM;
  // Error lines arrive in srcdoc coordinates: user source shifted down by the
  // shim block's newline count. Bake that offset into the page so the shims
  // can report USER-source line numbers (swapping digits keeps the count).
  const lineOff = (shims.match(/\n/g) || []).length;
  shims = shims.replace("__CV_LINEOFF=0", `__CV_LINEOFF=${lineOff}`);
  // Inject at the very TOP of the document (only the doctype may precede us,
  // or it would flip the page into quirks mode). Injecting "after <head>" by
  // regex trusted the DOCUMENT's structure: models produce html like
  // `<html lang="zh-CN"` with the closing > missing, whose tokenizer recovery
  // eats the literal <head> — and the shims injected beside it — so NOTHING
  // was instrumented and the console stayed silent no matter how broken the
  // page was. Scripts between doctype and <html> are spec-legal; the parser
  // hoists them into the implied head and later merges the real tag.
  const dt = html.match(/^\s*<!doctype[^>]*>/i);
  const at = dt && dt.index !== undefined ? dt.index + dt[0].length : 0;
  return html.slice(0, at) + shims + html.slice(at);
}

export function CanvasPanel({
  open,
  versions,
  index,
  busy,
  held = null,
  streamText = null,
  onSelectVersion,
  onReset,
  onManualEdit,
  onIterate,
  onFix,
  onStop,
  onExport,
  onOpenExternal,
  onClose,
}: {
  open: boolean;
  versions: CanvasVersion[];
  index: number;
  busy: boolean;
  /** The engine is at work elsewhere — a Code turn, a chat reply, a load —
   *  and says where: the box takes typing, an iteration waits. */
  held?: string | null;
  /** The model's partial output while an iteration streams (null when idle) —
   *  drives the Cursor-style live scan/diff in the code pane. */
  streamText?: string | null;
  onSelectVersion: (i: number) => void;
  /** Drop all iterations back to v1 (guarded by a confirm dialog here). */
  onReset: () => void;
  /** A hand-written source edit — lands as a new version. */
  onManualEdit: (html: string) => void;
  onIterate: (instruction: string) => void;
  onFix: (errorText: string) => void;
  /** Abort the in-flight iteration (wired to the engine's cancel). */
  onStop?: () => void;
  onExport: (html: string) => void;
  onOpenExternal: (html: string) => void;
  onClose: () => void;
}) {
  const { t, lang } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  useDialogFocus(box);
  const [instruction, setInstruction] = useState("");
  const [error, setError] = useState<CanvasError | null>(null);
  // How many DISTINCT errors this page generation produced (the banner shows
  // the first, the count keeps the rest visible).
  const [errorCount, setErrorCount] = useState(0);
  const [muted, setMuted] = useState(false);
  const [view, setView] = useState<"code" | "diff" | "console">("code");
  const [consoleLog, setConsoleLog] = useState<ConsoleEntry[]>([]);
  // DEV-only pipeline diagnostics: how many console messages ARRIVED vs were
  // kept, and why the last one was dropped — reads the fault location off the
  // screen instead of guessing (the empty-console hunt).
  const [conDiag, setConDiag] = useState({ raw: 0, dropped: "" });
  // Inferred scheme of the PREVIEWED page (shim postMessage). Drives the
  // stage backing: WebKit's dark-scheme subframe scrollbar has a transparent
  // track, so a white stage behind a dark page read as a blank white gutter.
  const [previewScheme, setPreviewScheme] = useState<"light" | "dark">("light");
  // Bumping remounts the iframe: scripts re-run from scratch (page refresh).
  const [reloadNonce, setReloadNonce] = useState(0);
  // Inspect selection: cv ids the user clicked (⌘/Ctrl toggles membership).
  const [selected, setSelected] = useState<number[]>([]);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  // Caret's current line in the manual editor — drives the backdrop's
  // active-line stripe (the textarea itself is transparent).
  const [editLine, setEditLine] = useState(0);
  const caretLine = (el: HTMLTextAreaElement) =>
    el.value.slice(0, el.selectionStart ?? 0).split("\n").length - 1;
  const editHlRef = useRef<HTMLPreElement>(null);
  const [inspect, setInspect] = useState(false);
  const [hotLine, setHotLine] = useState<number | null>(null);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const codeRef = useRef<HTMLDivElement | null>(null);
  const prevCount = useRef(versions.length);
  // Resizable layout: version-rail width and code-pane share, persisted.
  const [railW, setRailW] = useState(() => {
    try { return JSON.parse(localStorage.getItem("chaty.canvasLayout") ?? "{}").railW ?? 150; } catch { return 150; }
  });
  const [codePct, setCodePct] = useState(() => {
    try { return JSON.parse(localStorage.getItem("chaty.canvasLayout") ?? "{}").codePct ?? 50; } catch { return 50; }
  });
  const [dragging, setDragging] = useState<null | "rail" | "split">(null);
  const [full, setFull] = useState(() => {
    try { return !!JSON.parse(localStorage.getItem("chaty.canvasLayout") ?? "{}").full; } catch { return false; }
  });
  const confirmDialog = useConfirm();
  // The whole drag can land inside one JS task (fast hands, automation) —
  // before React commits `dragging`. The ref is the synchronous truth.
  const dragRef = useRef<null | "rail" | "split">(null);
  useEffect(() => {
    try { localStorage.setItem("chaty.canvasLayout", JSON.stringify({ railW, codePct, full })); } catch { /* ignore */ }
  }, [railW, codePct, full]);

  const current = versions[index];

  // Live scan while an iteration streams in.
  // Guarded by `busy`: a scan view must be impossible unless a generation is
  // actually running (a stray stream value once left the badge stuck on).
  const scan = useMemo(
    () => (busy && streamText !== null && streamText !== undefined && current ? buildScanView(current.html, streamText) : null),
    [busy, streamText, current],
  );

  // Element↔code correspondence: annotate the source once per version; the
  // preview renders the annotated html, the code pane renders the ORIGINAL
  // (what the model wrote — annotations are plumbing, not content).
  const annotated = useMemo(() => (current ? annotate(current.html) : null), [current]);
  const frameNonce = useMemo(
    () => (annotated ? Math.random().toString(36).slice(2, 10) : ""),
    [annotated],
  );
  const nonceRef = useRef(frameNonce);
  nonceRef.current = frameNonce;
  const srcDoc = useMemo(
    () => (annotated ? withShims(instrumentHtml(annotated.html), frameNonce) : ""),
    [annotated, frameNonce],
  );
  const codeLines = useMemo(() => (current ? highlightLines(current.html) : []), [current]);
  // Parent-context syntax gate: recovers the REAL SyntaxError text WebKit
  // muzzles inside the sandboxed frame ("Script error.").
  const precheckErrs = useMemo(
    () => (current ? precheckScripts(current.html, lang as "zh" | "en") : []),
    [current, lang],
  );
  const diff = useMemo(
    () => (index > 0 && current ? diffLines(versions[index - 1].html, current.html) : null),
    [versions, index, current],
  );

  // A fresh iteration/fix landing = show WHAT CHANGED first, not a black box.
  useEffect(() => {
    if (versions.length > prevCount.current && versions.length >= 2) {
      setView("diff");
    }
    prevCount.current = versions.length;
  }, [versions.length]);

  // Old error / hot line don't apply across version switches; and a version
  // with no predecessor has no diff to show — fall back to the code view.
  useEffect(() => {
    setError(null); setErrorCount(0);
    setHotLine(null);
    setPreviewScheme("light");
    // Keep entries from the CURRENT document generation: on WKWebView the
    // new srcdoc can post its first errors before this effect runs, and a
    // blind wipe ate them (the reported "console shows nothing" file).
    setConsoleLog((prev) => prev.filter((c) => c.nonce && c.nonce === nonceRef.current));
    setSelected([]);
    setEditing(false);
    if (index === 0 && view === "diff") setView("code");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, current?.html]);

  // The panel stays MOUNTED while closed (open=false renders nothing), so
  // console state survived a close — and reopening re-parses the same doc
  // (same generation nonce), stacking duplicate entries on top (owner
  // report). Closing wipes the per-open console state.
  useEffect(() => {
    if (!open) {
      setConsoleLog([]);
      setError(null); setErrorCount(0);
      setConDiag({ raw: 0, dropped: "" });
      setPreviewScheme("light");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Messages from the sandboxed (null-origin) preview: runtime errors + the
  // inspect shim's hover/pick reports.
  useEffect(() => {
    if (!open) return;
    const onMsg = (e: MessageEvent) => {
      const data = e.data as {
        __chatyCanvasError?: CanvasError;
        __chatyCvHover?: string;
        __chatyCvPick?: string;
      };
      const con = (data as { __chatyCvConsole?: { level: string; text: string; nonce?: string; fault?: boolean } })
        ?.__chatyCvConsole;
      if (con) {
        if (import.meta.env.DEV) setConDiag((d) => ({ ...d, raw: d.raw + 1 }));
        if (!con.nonce || con.nonce === nonceRef.current) {
          setConsoleLog((prev) => foldConsoleEntry(prev, con));
        } else if (import.meta.env.DEV) {
          setConDiag((d) => ({ ...d, dropped: `${con.nonce}≠${nonceRef.current}` }));
        }
      }
      const scheme = (data as { __chatyCvScheme?: "light" | "dark"; nonce?: string })?.__chatyCvScheme;
      if (scheme) {
        const n = (data as { nonce?: string }).nonce;
        if (!n || n === nonceRef.current) setPreviewScheme(scheme);
      }
      if (data?.__chatyCanvasError && !muted) {
        const d = data.__chatyCanvasError as CanvasError & { nonce?: string };
        if (!d.nonce || d.nonce === nonceRef.current) {
          setError((prev) => prev ?? d);
          setErrorCount((c) => c + 1);
        }
      }
      const sel = (data as { __chatyCvSelect?: { cv: string; multi: boolean } })?.__chatyCvSelect;
      if (sel && annotated) {
        const id = Number(sel.cv);
        setSelected((prev) => {
          if (sel.multi) {
            return prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
          }
          return prev.length === 1 && prev[0] === id ? [] : [id];
        });
        const line = annotated.lineOf[id];
        if (line !== undefined && !scan) {
          setView("code");
          setHotLine(line);
        }
      }
      const cv = data?.__chatyCvHover;
      if (cv !== undefined && annotated) {
        const line = annotated.lineOf[Number(cv)];
        if (line !== undefined && !scan) {
          setView("code");
          setHotLine(line);
        }
      }
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [open, muted, annotated]);

  // Follow the scan head while the model streams — unless the user scrolled
  // away to inspect (wheel/touch breaks follow; a pill resumes it). A fresh
  // generation always re-arms following.
  const scanRef = useRef<HTMLDivElement | null>(null);
  const [followScan, setFollowScan] = useState(true);
  // Rows outside a window around the head render as two spacer blocks, so a
  // long document doesn't rebuild thousands of DOM rows every stream tick.
  const [scanWin, setScanWin] = useState(0);
  const SCAN_ROW_H = 19; // .cvp-code line-height — spacer math relies on it
  const SCAN_OVERSCAN = 140;
  useEffect(() => {
    if (busy) setFollowScan(true);
  }, [busy]);
  useEffect(() => {
    if (!scan) return;
    if (followScan) {
      const head = scan.scanIndex ?? scan.rows.length - 1;
      setScanWin(Math.max(0, head - SCAN_OVERSCAN));
    }
  }, [scan, followScan]);
  useEffect(() => {
    if (!followScan || !scan || scan.scanIndex === null || !scanRef.current) return;
    // Row-arithmetic scroll (rows are a fixed 19px): element-based
    // scrollIntoView chases geometry that the window spacers shift in the
    // same commit, so its animation lands short.
    const el = scanRef.current;
    const target = Math.max(0, scan.scanIndex * SCAN_ROW_H + 8 - el.clientHeight / 2);
    el.scrollTo({ top: target, behavior: "smooth" });
  }, [scan, followScan, scanWin]);
  const onScanUserScroll = () => setFollowScan(false);
  const onScanScroll = () => {
    // Off-follow, the render window tracks the viewport instead of the head.
    if (followScan || !scanRef.current) return;
    const first = Math.floor(scanRef.current.scrollTop / SCAN_ROW_H);
    setScanWin((w) => {
      const next = Math.max(0, first - SCAN_OVERSCAN);
      return Math.abs(next - w) > SCAN_OVERSCAN / 2 ? next : w;
    });
  };

  // Keep the hot line in view while inspecting from the preview side.
  useEffect(() => {
    if (hotLine === null || !codeRef.current) return;
    const el = codeRef.current.querySelector(`[data-ln="${hotLine}"]`);
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [hotLine]);

  // (Re-)arm the inspect shim on toggle and after every preview reload.
  const armInspect = (on: boolean) => {
    frameRef.current?.contentWindow?.postMessage({ __chatyCvArm: on }, "*");
  };
  useEffect(() => {
    armInspect(inspect);
    if (!inspect) setSelected([]);
  }, [inspect, srcDoc]);

  // Mirror the selection into the preview (and re-apply after reloads).
  useEffect(() => {
    frameRef.current?.contentWindow?.postMessage({ __chatyCvSetSel: selected.map(String) }, "*");
  }, [selected, srcDoc, reloadNonce]);

  useEsc(onClose, open);

  if (!open || !current) return null;

  const submit = () => {
    const text = instruction.trim();
    if (!text || busy || held) return;
    setInstruction("");
    if (selected.length && annotated && current) {
      const lines = current.html.split("\n");
      const items = selected
        .map((id) => {
          const ln = annotated.lineOf[id];
          const snippet = (lines[ln] ?? "").trim().slice(0, 100);
          return `- L${ln + 1}: ${snippet}`;
        })
        .join("\n");
      setSelected([]);
      onIterate(`${t("canvasSelPrefix")}\n${items}\n\n${text}`);
      return;
    }
    onIterate(text);
  };

  // Divider drags (pointer capture; the iframe eats moves otherwise, so the
  // stage carries a .dragging class that turns off frame pointer events).
  const startDrag = (which: "rail" | "split") => (e: React.PointerEvent) => {
    e.preventDefault();
    try {
      (e.target as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      /* synthetic pointers may lack a capturable id */
    }
    dragRef.current = which;
    setDragging(which);
  };
  const onDragMove = (e: React.PointerEvent) => {
    const dragging = dragRef.current;
    if (!dragging) return;
    const body = e.currentTarget as HTMLElement;
    if (dragging === "rail") {
      const r = body.getBoundingClientRect();
      setRailW(Math.min(340, Math.max(96, e.clientX - r.left)));
    } else {
      const stage = body.querySelector(".canvas-stage")?.getBoundingClientRect();
      if (!stage || stage.width < 1) return;
      const pct = ((stage.right - e.clientX) / stage.width) * 100;
      setCodePct(Math.min(85, Math.max(15, pct)));
    }
  };
  const endDrag = () => {
    dragRef.current = null;
    setDragging(null);
  };

  // Code line → preview element: flash the first element that starts on (or
  // before) the clicked line.
  const flashLine = (ln: number) => {
    if (!annotated) return;
    setHotLine(ln);
    let best = -1;
    for (let cv = 0; cv < annotated.lineOf.length; cv++) {
      if (annotated.lineOf[cv] <= ln) best = cv;
      else break;
    }
    if (best >= 0) {
      frameRef.current?.contentWindow?.postMessage({ __chatyCvFlash: String(best) }, "*");
    }
  };

  return createPortal(
    <div className={`canvas-overlay ${full ? "full" : ""}`}>
      <div className="canvas" ref={box} tabIndex={-1}>
        <div className="canvas-head" data-tauri-drag-region>
          <span className="canvas-title">{t("canvasTitle")}</span>
          <span className="canvas-ver-label">
            v{index + 1}/{versions.length}
          </span>
          <div className="canvas-head-actions">
            <button
              className="canvas-hbtn"
              title={t("canvasResetHint")}
              disabled={versions.length <= 1 || busy}
              onClick={() => {
                void (async () => {
                  if (
                    await confirmDialog({
                      title: t("canvasReset"),
                      message: t("canvasResetConfirm"),
                      confirmLabel: t("canvasReset"),
                      danger: true,
                    })
                  ) {
                    onReset();
                  }
                })();
              }}
            >
              {t("canvasReset")}
            </button>
            <button
              className="canvas-hbtn icon"
              title={t("canvasReload")}
              onClick={() => {
                setConsoleLog([]);
                setError(null); setErrorCount(0);
                setReloadNonce((n) => n + 1);
              }}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                <path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v5h-5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            <button
              className="canvas-hbtn icon"
              title={full ? t("canvasExitFull") : t("canvasFull")}
              onClick={() => setFull(!full)}
            >
              {full ? (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                  <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              ) : (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                  <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              )}
            </button>
            <button
              className="canvas-hbtn"
              title={t("canvasOpenExt")}
              onClick={() => onOpenExternal(current.html)}
            >
              {t("canvasOpenExt")}
            </button>
            <button
              className="canvas-hbtn"
              title={t("canvasExport")}
              onClick={() => onExport(current.html)}
            >
              <IconDownload size={13} style={{ marginRight: 5 }} />
              {t("canvasExport")}
            </button>
            <button className="canvas-close" title={t("closePreview")} onClick={onClose}>
              <Icon name="x" size={12} strokeWidth={2.2} />
            </button>
          </div>
        </div>

        <div
          className={`canvas-body ${dragging ? "dragging" : ""}`}
          onPointerMove={onDragMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        >
          <div className="canvas-versions" style={{ width: railW, flex: "none" }}>
            {versions.map((v, i) => (
              <button
                key={i}
                className={`canvas-ver ${i === index ? "active" : ""}`}
                // Mid-generation the scan diffs the stream against the version
                // that was current at start — switching now would render the
                // scan against the wrong base.
                disabled={busy && i !== index}
                onClick={() => onSelectVersion(i)}
                title={v.note}
              >
                <span className="cv-num">v{i + 1}</span>
                <span className="cv-note">{v.note}</span>
              </button>
            ))}
          </div>

          <div
            className="cv-divider rail"
            role="separator"
            aria-orientation="vertical"
            aria-label={t("canvasDragHint")}
            onPointerDown={startDrag("rail")}
            onDoubleClick={() => setRailW(150)}
          />
          <div
            className="canvas-stage split"
            style={previewScheme === "dark" ? { background: "#161616" } : undefined}
          >
            <div className="canvas-pane preview" style={{ flex: `1 1 ${100 - codePct}%` }}>
              <iframe
                key={`${index}-${reloadNonce}`}
                ref={frameRef}
                className="canvas-frame"
                aria-label={t("canvasTitle")}
                srcDoc={srcDoc}
                sandbox="allow-scripts allow-modals allow-forms allow-popups allow-pointer-lock"
                onLoad={() => armInspect(inspect)}
              />
              {busy && !scan && (
                <div className="canvas-busy">
                  <span className="going">{t("canvasGenerating")}</span>
                </div>
              )}
            </div>

            <div
              className="cv-divider split"
              role="separator"
              aria-orientation="vertical"
              aria-label={t("canvasDragHint")}
              onPointerDown={startDrag("split")}
              onDoubleClick={() => setCodePct(50)}
            />
            <div className="canvas-pane codepane" style={{ flex: `1 1 ${codePct}%` }}>
              <div className="cvp-head">
                <button
                  className={`cvp-inspect ${inspect ? "active" : ""}`}
                  title={t("canvasInspectHint")}
                  aria-label={t("canvasInspect")}
                  onClick={() => setInspect(!inspect)}
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                    <path d="M3 3l8 19 2.5-7.5L21 12z" strokeLinejoin="round" />
                  </svg>
                  <span className="cvp-word">{t("canvasInspect")}</span>
                </button>
                <span className="cvp-spacer" />
                {scan && (
                  <span className="cvp-scanning">
                    <span className="going">{t("canvasScanning")}</span>
                  </span>
                )}
                {diff && (
                  <span className="cvp-diffstat">
                    <span className="plus">+{diff.added}</span> <span className="minus">−{diff.removed}</span>
                  </span>
                )}
                <button
                  className="cvp-inspect"
                  disabled={!!scan || busy || editing}
                  title={t("canvasEditCodeHint")}
                  onClick={() => {
                    setDraft(current.html);
                    setEditing(true);
                  }}
                >
                  {t("canvasEditCode")}
                </button>
                <div className="cvp-tabs" role="group" aria-label={t("canvasView")}>
                <button
                  className={`cvp-tab ${view === "code" && !scan ? "active" : ""}`}
                  aria-pressed={view === "code" && !scan}
                  disabled={!!scan}
                  onClick={() => setView("code")}
                >
                  {t("canvasCode")}
                </button>
                <button
                  className={`cvp-tab ${view === "diff" && !scan ? "active" : ""}`}
                  aria-pressed={view === "diff" && !scan}
                  disabled={!diff || !!scan}
                  title={diff ? "" : t("canvasNoDiff")}
                  onClick={() => diff && setView("diff")}
                >
                  {t("canvasDiff")}
                </button>
                <button
                  className={`cvp-tab ${view === "console" && !scan ? "active" : ""}`}
                  aria-pressed={view === "console" && !scan}
                  disabled={!!scan}
                  onClick={() => setView("console")}
                >
                  {t("canvasConsole")}
                  {(() => {
                    // A console.error() PRINT is an error-level log, not a fault — pages that
                    // work fine must not light the red badge (owner call).
                    const errs = consoleLog.filter((c) => c.fault).length + precheckErrs.length;
                    // Warnings never badge either (owner call): the badge is a
                    // "the page is broken" signal, nothing softer.
                    return errs > 0 ? <span className="cvp-conbadge err">{errs}</span> : null;
                  })()}
                </button>
                </div>
              </div>

              {editing ? (
                <div className="cvp-editwrap">
                  {/* Highlight lives in a backdrop <pre>; the textarea floats
                      transparent on top (text invisible, caret kept) so hand
                      edits stay syntax-colored. Oversized docs fall back to
                      the plain editor rather than re-highlighting per keystroke. */}
                  {draft.length <= 60000 ? (
                    <div className="cvp-editstack">
                      <pre className="cvp-edit-hl hljs" ref={editHlRef} aria-hidden="true">
                        {highlightLines(draft).map((h, i) => (
                          <div
                            key={i}
                            className={i === editLine ? "cvp-edit-line active" : "cvp-edit-line"}
                            dangerouslySetInnerHTML={{ __html: h || "&nbsp;" }}
                          />
                        ))}
                      </pre>
                      {/* wrap="off": WKWebView soft-wraps textareas regardless
                          of white-space:pre — one wrapped long line shifts
                          every later line off its highlight (the reported
                          selection drift). */}
                      <textarea
                        className="cvp-editor overlay"
                        value={draft}
                        wrap="off"
                        spellCheck={false}
                        onChange={(e) => {
                          setDraft(e.target.value);
                          setEditLine(caretLine(e.currentTarget));
                        }}
                        onSelect={(e) => setEditLine(caretLine(e.currentTarget))}
                        onKeyUp={(e) => setEditLine(caretLine(e.currentTarget))}
                        onClick={(e) => setEditLine(caretLine(e.currentTarget))}
                        onScroll={(e) => {
                          const el = editHlRef.current;
                          if (el) {
                            el.scrollTop = e.currentTarget.scrollTop;
                            el.scrollLeft = e.currentTarget.scrollLeft;
                          }
                        }}
                      />
                    </div>
                  ) : (
                    <textarea
                      className="cvp-editor"
                      value={draft}
                      wrap="off"
                      spellCheck={false}
                      onChange={(e) => setDraft(e.target.value)}
                    />
                  )}
                  <div className="cvp-editbar">
                    <button className="cvp-tab" onClick={() => setEditing(false)}>
                      {t("cancel")}
                    </button>
                    <button
                      className="cvp-tab primary"
                      disabled={!draft.trim() || draft === current.html}
                      onClick={() => {
                        setEditing(false);
                        onManualEdit(draft);
                      }}
                    >
                      {t("canvasSaveEdit")}
                    </button>
                  </div>
                </div>
              ) : scan ? (
                <div
                  className="cvp-code cvp-scanview"
                  ref={scanRef}
                  onWheel={onScanUserScroll}
                  onTouchMove={onScanUserScroll}
                  onScroll={onScanScroll}
                >
                  {scan.mode === "waiting" && (
                    <div className="cvp-scan-note">{t("canvasScanWaiting")}</div>
                  )}
                  {scanWin > 0 && <div style={{ height: scanWin * SCAN_ROW_H }} aria-hidden="true" />}
                  {scan.rows.slice(scanWin, scanWin + SCAN_OVERSCAN * 2).map((r, k) => {
                    const i = scanWin + k;
                    return (
                      <div
                        key={i}
                        data-scan={i}
                        className={`cm-dl ${r.kind === "pending" ? "ctx cvp-pending" : r.kind} ${i === scan.scanIndex ? "cvp-scanhead" : ""}`}
                      >
                        <span className="cm-dl-mark">
                          {r.kind === "add" ? "+" : r.kind === "del" ? "-" : " "}
                        </span>
                        {r.text}
                      </div>
                    );
                  })}
                  {scan.rows.length > scanWin + SCAN_OVERSCAN * 2 && (
                    <div
                      style={{ height: (scan.rows.length - scanWin - SCAN_OVERSCAN * 2) * SCAN_ROW_H }}
                      aria-hidden="true"
                    />
                  )}
                  {!followScan && (
                    <button className="cvp-follow" onClick={() => setFollowScan(true)}>
                      {t("canvasFollow")}
                    </button>
                  )}
                </div>
              ) : view === "console" ? (
                <div className="cvp-code cvp-console">
                  {import.meta.env.DEV && (
                    <div className="cvp-scan-note">
                      [diag] gen={frameNonce} raw={conDiag.raw} kept={consoleLog.length}
                      {conDiag.dropped ? ` lastDrop=${conDiag.dropped}` : ""}
                    </div>
                  )}
                  {precheckErrs.map((p, i) => (
                    <div key={`pc${i}`} className="cvp-con-row error">
                      <span className="cvp-con-lv">error</span>
                      {p}
                    </div>
                  ))}
                  {consoleLog.length === 0 && precheckErrs.length === 0 ? (
                    <div className="cvp-scan-note">{t("canvasConsoleEmpty")}</div>
                  ) : consoleLog.length === 0 ? null : (
                    consoleLog.map((c, i) => (
                      <div key={i} className={`cvp-con-row ${c.level}`}>
                        <span className="cvp-con-lv">{c.level}</span>
                        {(c.count ?? 1) > 1 && <span className="cvp-con-count">×{c.count}</span>}
                        {c.text}
                      </div>
                    ))
                  )}
                </div>
              ) : view === "code" ? (
                <div className="cvp-code hljs" ref={codeRef}>
                  {codeLines.map((h, ln) => (
                    <div
                      key={ln}
                      data-ln={ln}
                      className={`cvp-line ${ln === hotLine ? "hot" : ""}`}
                      onClick={() => flashLine(ln)}
                    >
                      <span className="cvp-ln">{ln + 1}</span>
                      <span className="cvp-src" dangerouslySetInnerHTML={{ __html: h || " " }} />
                    </div>
                  ))}
                </div>
              ) : (
                <div className="cvp-code cvp-diffview">
                  {diff?.rows.map((r, i) => (
                    <div key={i} className={`cm-dl ${r.kind}`}>
                      <span className="cm-dl-mark">{r.kind === "add" ? "+" : r.kind === "del" ? "-" : " "}</span>
                      {r.text}
                    </div>
                  ))}
                  {diff?.truncated && <div className="cm-dl ctx cm-dl-more">…</div>}
                </div>
              )}
            </div>
          </div>
        </div>

        {error && !muted && (
          <div className="canvas-heal">
            <span className="canvas-heal-msg">
              {t("canvasHealMsg")}
              <code>{error.message}</code>
              {errorCount > 1 && <span className="canvas-heal-more">{t("canvasErrMore", { n: errorCount })}</span>}
            </span>
            <div className="canvas-heal-actions">
              <button
                className="canvas-heal-fix"
                disabled={busy || !!held}
                onClick={() => {
                  // One click hands the model EVERY current error, not just
                  // the banner's — fixing them one round-trip at a time was
                  // the reported multi-error grind.
                  onFix(
                    buildFixPayload(
                      `${error.message}${error.detail ? ` (${error.detail})` : ""}`,
                      [...precheckErrs, ...consoleLog.filter((c) => c.fault).map((c) => c.text)],
                      lang as "zh" | "en",
                    ),
                  );
                  setError(null); setErrorCount(0);
                }}
              >
                {t("canvasFixBtn")}
              </button>
              <button className="canvas-heal-ghost" onClick={() => { setError(null); setErrorCount(0); }}>
                {t("canvasIgnore")}
              </button>
              <button
                className="canvas-heal-ghost"
                onClick={() => {
                  setMuted(true);
                  setError(null); setErrorCount(0);
                }}
              >
                {t("canvasMute")}
              </button>
            </div>
          </div>
        )}

        <div className="canvas-foot">
        <Exit ms={220} collapse>
          {held && !busy ? (
            <div className="canvas-held">
              <BusyNote text={held} />
            </div>
          ) : null}
        </Exit>
        <div className="canvas-composer" onMouseDown={focusBoxText}>
          {selected.length > 0 && annotated && (
            <div className="canvas-selbar">
              <span className="canvas-selhint">
                {t("canvasSelHint").replace("{n}", String(selected.length))}
              </span>
              {selected.map((id) => (
                <button
                  key={id}
                  className="canvas-selchip"
                  onClick={() => setSelected((prev) => prev.filter((x) => x !== id))}
                >
                  {"<" + (annotated.tagOf[id] ?? "?") + ">"} · L{(annotated.lineOf[id] ?? 0) + 1}
                  <span className="canvas-selx"><Icon name="x" size={9} strokeWidth={2.4} /></span>
                </button>
              ))}
              <button className="canvas-selclear" onClick={() => setSelected([])}>
                {t("canvasSelClear")}
              </button>
            </div>
          )}
          <div className="canvas-line">
            <input
              className="canvas-input"
              data-boxtext=""
              placeholder={editing ? t("canvasComposerEditing") : t("canvasIterate")}
              aria-label={t("canvasIterate")}
              value={instruction}
              disabled={busy || editing}
              onChange={(e) => setInstruction(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !imeEnter(e)) {
                  e.preventDefault();
                  submit();
                }
              }}
            />
            {busy && onStop ? (
              <button className="send-btn stop" onClick={onStop} title={t("stopTitle")} aria-label={t("stopTitle")}>
                <IconStop size={20} />
              </button>
            ) : (
              <button className="send-btn" disabled={busy || editing || !instruction.trim() || !!held} onClick={submit} title={t("canvasSend")} aria-label={t("canvasSend")}>
                <IconSendUp size={20} />
              </button>
            )}
          </div>
        </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
