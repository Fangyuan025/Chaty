import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toComposer, useEsc } from "../lib/focus";
import { imeEnter } from "../lib/ime";
import { watchContentHeight } from "../lib/autoGrow";
import { focusBoxText } from "../lib/composerBox";
import { localSave } from "../lib/localSave";
import { MOD } from "../lib/modKey";
import { useMedia } from "../lib/useMedia";
import { useI18n } from "../lib/i18n";
import { useConfirm } from "./ConfirmModal";
import { Icon } from "./Icon";
import { STORAGE_SHIM } from "./Markdown";
import { IconSendUp, IconStop } from "./icons";
import { BusyNote } from "./BusyNote";
import { ChangeView, CodeEditor, CodeView, LiveView } from "./CanvasCode";
import { CanvasFrame } from "./CanvasFrame";
import { CanvasTalk } from "./CanvasTalk";
import { Exit } from "./Exit";
import type { Canvas } from "./useCanvas";
import VersionNav from "./VersionNav";
import {
  annotate,
  buildFixPayload,
  elementAt,
  elementName,
  elementSource,
  highlightLines,
  INSPECT_SHIM,
  instrumentHtml,
  precheckScripts,
} from "../lib/canvasSource";
import { buildScanView, fullDiffRows } from "../lib/canvasStream";
import { baseOf, countsOf } from "../lib/canvasTask";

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

/** What is beside the page. */
type View = "talk" | "code" | "diff" | "console";

/** The design canvas: a page written by the model, changed by asking. The page
 *  has all the height there is; beside it are the talk about it, its code,
 *  what the last change did, and what it prints, with the message box at their
 *  foot and never over the page. */
export function CanvasPage({
  canvas,
  open,
  shown,
  held = null,
  planFirst,
  onPlanFirst,
  onExport,
  onOpenExternal,
  onBack,
  sendKey = "enter",
}: {
  canvas: Canvas;
  /** Closed, it keeps what was typed and chosen, and draws nothing. */
  open: boolean;
  /** What the window shows now: another mode's page may be up. */
  shown: boolean;
  /** The engine is at work elsewhere — a Code turn, a chat reply, a load —
   *  and says where: the box takes typing, a change waits. */
  held?: string | null;
  planFirst: boolean;
  onPlanFirst: (on: boolean) => void;
  onExport: (html: string) => void;
  onOpenExternal: (html: string) => void;
  onBack: () => void;
  sendKey?: "enter" | "modEnter";
}) {
  const { t, lang } = useI18n();
  const { versions, index, task, busy, stream } = canvas;
  const inputRef = useRef<HTMLTextAreaElement>(null);
  /** No room in the box for the hint about its key. */
  const narrow = useMedia("(max-width: 1100px)");
  const [instruction, setInstruction] = useState("");
  const [error, setError] = useState<CanvasError | null>(null);
  // How many DISTINCT errors this page generation produced (the banner shows
  // the first, the count keeps the rest visible).
  const [errorCount, setErrorCount] = useState(0);
  const [muted, setMuted] = useState(false);
  const [view, setView] = useState<View>("talk");
  const [consoleLog, setConsoleLog] = useState<ConsoleEntry[]>([]);
  // Inferred scheme of the PREVIEWED page (shim postMessage). Drives the
  // stage backing: WebKit's dark-scheme subframe scrollbar has a transparent
  // track, so a white stage behind a dark page read as a blank white gutter.
  const [previewScheme, setPreviewScheme] = useState<"light" | "dark">("light");
  // Bumping remounts the iframe: scripts re-run from scratch (page refresh).
  const [reloadNonce, setReloadNonce] = useState(0);
  // Elements picked on the page (⌘/Ctrl toggles membership).
  const [selected, setSelected] = useState<number[]>([]);
  const sent = useRef<number[]>([]);
  const [draft, setDraft] = useState<string | null>(null);
  const editing = draft !== null;
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const [inspect, setInspect] = useState(false);
  const [hotLine, setHotLine] = useState<number | null>(null);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const scrolled = useRef({ x: 0, y: 0 });
  const codeRef = useRef<HTMLDivElement | null>(null);
  const [codePct, setCodePct] = useState(() => {
    try { return JSON.parse(localStorage.getItem("chaty.canvasLayout") ?? "{}").codePct ?? 44; } catch { return 44; }
  });
  const [dragging, setDragging] = useState(false);
  const confirmDialog = useConfirm();
  // The whole drag can land inside one JS task (fast hands, automation) —
  // before React commits `dragging`. The ref is the synchronous truth.
  const dragRef = useRef(false);
  useEffect(() => {
    localSave("chaty.canvasLayout", JSON.stringify({ codePct }));
  }, [codePct]);

  const current = versions[index];
  const before = index > 0 ? versions[baseOf(versions, index)] : undefined;
  const writing = task?.stage === "writing";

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
  const doc = useMemo(
    () => ({ key: `${frameNonce}-${reloadNonce}`, src: annotated ? withShims(instrumentHtml(annotated.html), frameNonce) : "" }),
    [annotated, frameNonce, reloadNonce],
  );
  const codeLines = useMemo(() => (current ? highlightLines(current.html) : []), [current]);
  /** The change as it comes, against the page it is made in. */
  const base = task ? versions[task.from] : undefined;
  const scan = useMemo(() => (writing && stream !== null && base ? buildScanView(base.html, stream) : null), [writing, stream, base]);
  const baseLines = useMemo(() => (base === current || !base ? codeLines : highlightLines(base.html)), [base, current, codeLines]);
  // Parent-context syntax gate: recovers the REAL SyntaxError text WebKit
  // muzzles inside the sandboxed frame ("Script error.").
  const precheckErrs = useMemo(
    () => (current ? precheckScripts(current.html, lang as "zh" | "en") : []),
    [current, lang],
  );

  // A change being talked about is seen; one that came in while the code was
  // read shows what it did there.
  const stage = task?.stage;
  useEffect(() => {
    if (stage === "planning" || stage === "failed") setView("talk");
    else if (stage === "writing") setView((v) => (v === "code" ? v : "talk"));
  }, [stage]);
  const had = useRef(versions.length);
  const flashNext = useRef(false);
  useEffect(() => {
    if (versions.length > had.current && versions.length >= 2) {
      setView((v) => (v === "code" ? "diff" : v));
      flashNext.current = versions[versions.length - 1].kind !== "hand";
    }
    had.current = versions.length;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [versions.length]);

  // Old error / hot line don't apply across version switches; and a version
  // with no predecessor has no change to show.
  useEffect(() => {
    setError(null); setErrorCount(0);
    setHotLine(null);
    // Keep entries from the CURRENT document generation: on WKWebView the
    // new srcdoc can post its first errors before this effect runs, and a
    // blind wipe ate them (the reported "console shows nothing" file).
    setConsoleLog((prev) => prev.filter((c) => c.nonce && c.nonce === nonceRef.current));
    setSelected([]);
    setDraft(null);
    if (index === 0) setView((v) => (v === "diff" ? "code" : v));
  }, [index, current?.html]);

  // The panel stays MOUNTED while closed (open=false renders nothing), so
  // console state survived a close — and reopening re-parses the same doc
  // (same generation nonce), stacking duplicate entries on top (owner
  // report). Closing wipes the per-open console state.
  useEffect(() => {
    if (!open) {
      setConsoleLog([]);
      setError(null); setErrorCount(0);
      setPreviewScheme("light");
      setInspect(false);
    }
  }, [open]);

  // Messages from the sandboxed (null-origin) preview: runtime errors + the
  // inspect shim's hover/pick reports.
  useEffect(() => {
    if (!open) return;
    const onMsg = (e: MessageEvent) => {
      const data = (e.data ?? {}) as {
        __chatyCanvasError?: CanvasError & { nonce?: string };
        __chatyCvConsole?: { level: string; text: string; nonce?: string; fault?: boolean };
        __chatyCvScheme?: "light" | "dark";
        __chatyCvScroll?: { x: number; y: number };
        __chatyCvSelect?: { cv: string; multi: boolean };
        __chatyCvHover?: string;
        __chatyCvEsc?: 1;
        nonce?: string;
      };
      const mine = (n?: string) => !n || n === nonceRef.current;
      const con = data.__chatyCvConsole;
      if (con && mine(con.nonce)) setConsoleLog((prev) => foldConsoleEntry(prev, con));
      if (data.__chatyCvScheme && mine(data.nonce)) setPreviewScheme(data.__chatyCvScheme);
      if (data.__chatyCvScroll && mine(data.nonce)) scrolled.current = data.__chatyCvScroll;
      const err = data.__chatyCanvasError;
      if (err && !muted && mine(err.nonce)) {
        setError((prev) => prev ?? err);
        setErrorCount((c) => c + 1);
      }
      if (data.__chatyCvEsc) setInspect(false);
      if (!annotated) return;
      const line = (cv: string) => {
        const ln = annotated.lineOf[Number(cv)];
        // Its lines are gone to where they are read, and not otherwise: each
        // element the pointer went over turned the pane to the code.
        if (ln !== undefined) setHotLine(ln);
      };
      const sel = data.__chatyCvSelect;
      if (sel) {
        const id = Number(sel.cv);
        setSelected((prev) => {
          if (sel.multi) return prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
          return prev.length === 1 && prev[0] === id ? [] : [id];
        });
        line(sel.cv);
        // What is to be done with it is typed next.
        inputRef.current?.focus();
      }
      if (data.__chatyCvHover !== undefined) line(data.__chatyCvHover);
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [open, muted, annotated]);

  // Keep the hot line in view while inspecting from the preview side.
  useEffect(() => {
    if (hotLine === null || !codeRef.current) return;
    const el = codeRef.current.querySelector(`[data-ln="${hotLine}"]`);
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [hotLine, view]);

  const post = (m: object) => frameRef.current?.contentWindow?.postMessage(m, "*");
  // What is picked stays picked as the picking ends: the page can be used
  // again, and what is wanted of it typed.
  useEffect(() => {
    post({ __chatyCvArm: inspect });
  }, [inspect]);
  // Mirror the selection into the preview.
  useEffect(() => {
    post({ __chatyCvSetSel: selected.map(String) });
  }, [selected]);
  /** A page has come up: what it is to know of, and where it was changed. */
  const onShown = () => {
    post({ __chatyCvArm: inspect });
    post({ __chatyCvSetSel: selected.map(String) });
    if (!flashNext.current || !before || !annotated) return;
    flashNext.current = false;
    for (const r of fullDiffRows(before.html, current.html)) {
      const cv = r.kind === "add" ? elementAt(annotated, r.b!) : -1;
      if (cv < 0) continue;
      post({ __chatyCvFlash: String(cv) });
      break;
    }
  };

  const leaveEdit = async () => {
    if (draft !== null && current && draft !== current.html) {
      const ok = await confirmDialog({ message: t("canvasDropEdit"), confirmLabel: t("canvasDropEditGo"), danger: true });
      if (!ok) return;
    }
    setDraft(null);
  };
  const saveEdit = () => {
    if (draft === null || !draft.trim() || draft === current?.html) return;
    setDraft(null);
    canvas.hand(draft);
  };

  // What is on top of the page goes first, and the page last.
  useEsc(() => {
    if (inspect) setInspect(false);
    else if (editing) void leaveEdit();
    else onBack();
  }, open && shown);
  const up = open && shown && !!current;
  useEffect(() => {
    if (up) toComposer();
  }, [up]);
  useLayoutEffect(() => {
    const el = inputRef.current;
    const row = el?.parentElement;
    if (!el || !row) return;
    return watchContentHeight(el, row, 160);
  }, [instruction, up]);

  if (!open || !current || !annotated) return null;

  const ready = stage === "ready";
  const names = selected.map((id) => elementName(current.html, annotated, id));
  const submit = () => {
    const text = instruction.trim();
    if (busy || held || editing || (!text && !ready)) return;
    const picked = selected.map((id, i) => ({
      name: `<${names[i].tag}>${names[i].words ? ` ${names[i].words}` : ""}`,
      html: elementSource(current.html, annotated, id),
    }));
    sent.current = selected;
    if (!canvas.send(text, picked)) return;
    setInstruction("");
    setSelected([]);
    setInspect(false);
  };
  const stop = () => {
    const back = canvas.stop();
    if (!back) return;
    setInstruction((cur) => cur || back.text);
    if (back.picked.length) setSelected(sent.current);
    inputRef.current?.focus();
  };

  // Divider drags (pointer capture; the iframe eats moves otherwise, so the
  // stage carries a .dragging class that turns off frame pointer events).
  const startDrag = (e: React.PointerEvent) => {
    e.preventDefault();
    try {
      (e.target as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      /* synthetic pointers may lack a capturable id */
    }
    dragRef.current = true;
    setDragging(true);
  };
  const onDragMove = (e: React.PointerEvent) => {
    if (!dragRef.current) return;
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    if (r.width < 1) return;
    setCodePct(Math.min(85, Math.max(15, ((r.right - e.clientX) / r.width) * 100)));
  };
  const endDrag = () => {
    dragRef.current = false;
    setDragging(false);
  };

  // Code line → preview element: flash the first element that starts on (or
  // before) the clicked line.
  const flashLine = (ln: number) => {
    setHotLine(ln);
    const cv = elementAt(annotated, ln);
    if (cv >= 0) post({ __chatyCvFlash: String(cv) });
  };

  const reset = async () => {
    const ok = await confirmDialog({
      title: t("canvasReset"),
      message: t("canvasResetConfirm"),
      confirmLabel: t("canvasReset"),
      danger: true,
    });
    if (ok) canvas.reset();
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== "Enter" || imeEnter(e)) return;
    if (sendKey === "modEnter" ? !(e.metaKey || e.ctrlKey) : e.shiftKey) return;
    e.preventDefault();
    submit();
  };
  const clearError = () => {
    setError(null);
    setErrorCount(0);
  };
  /** Lines changed: by the version that is shown, or so far. */
  const counts =
    view === "diff"
      ? countsOf(versions, index)
      : view === "code" && scan && scan.mode !== "waiting"
        ? { added: scan.rows.filter((r) => r.kind === "add").length, removed: scan.rows.filter((r) => r.kind === "del").length }
        : null;
  // A console.error() PRINT is an error-level log, not a fault — pages that
  // work fine must not light the red badge (owner call). Nor do warnings: the
  // badge says the page is broken, nothing softer.
  const faults = consoleLog.filter((c) => c.fault).length + precheckErrs.length;
  const tab = (v: View, label: string, more?: { disabled?: boolean; title?: string; badge?: number }) => (
    <button
      className={`cvp-tab ${view === v ? "active" : ""}`}
      aria-pressed={view === v}
      disabled={more?.disabled || (editing && v !== "code")}
      title={more?.title}
      onClick={() => setView(v)}
    >
      {label}
      {more?.badge ? <span className="cvp-conbadge err">{more.badge}</span> : null}
    </button>
  );
  const box = editing
    ? t("canvasComposerEditing")
    : t(
        ready
          ? narrow ? "canvasReadyShort" : sendKey === "modEnter" ? "canvasReadyBoxMod" : "canvasReadyBox"
          : narrow ? "canvasIterateShort" : sendKey === "modEnter" ? "canvasIterateMod" : "canvasIterate",
        { mod: MOD },
      );

  return (
    <div className="main canvas-page" style={shown ? undefined : { display: "none" }}>
      <div
        className={`canvas-body ${dragging ? "dragging" : ""}`}
        onPointerMove={onDragMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        <div className="canvas-stage split">
          <div className="canvas-pane preview" style={{ flex: `1 1 ${100 - codePct}%` }}>
            <div className="cvp-head">
              <VersionNav at={index} n={versions.length} disabled={busy} onTurn={canvas.select} />
              <span className="cvp-spacer" />
              <button
                className="cvp-btn"
                title={t("canvasReload")}
                aria-label={t("canvasReload")}
                onClick={() => {
                  setConsoleLog([]);
                  clearError();
                  setReloadNonce((n) => n + 1);
                }}
              >
                <Icon name="refresh" size={13} />
              </button>
              <button className="cvp-btn" title={t("canvasOpenExt")} aria-label={t("canvasOpenExt")} onClick={() => onOpenExternal(current.html)}>
                <Icon name="external-link" size={13} />
                <span className="cvp-word">{t("canvasOpenExt")}</span>
              </button>
              <button className="cvp-btn" title={t("canvasExport")} aria-label={t("canvasExport")} onClick={() => onExport(current.html)}>
                <Icon name="download" size={13} />
                <span className="cvp-word">{t("canvasExport")}</span>
              </button>
            </div>
            <CanvasFrame doc={doc} dark={previewScheme === "dark"} frameRef={frameRef} scroll={scrolled} onShown={onShown} />
          </div>

          <div
            className="cv-divider split"
            role="separator"
            aria-orientation="vertical"
            aria-label={t("canvasDragHint")}
            onPointerDown={startDrag}
            onDoubleClick={() => setCodePct(44)}
          />
          <div className="canvas-pane codepane" style={{ flex: `1 1 ${codePct}%` }}>
            <div className="cvp-head">
              <div className="cvp-tabs" role="group" aria-label={t("canvasView")}>
                {tab("talk", t("canvasTalk"))}
                {tab("code", t("canvasCode"))}
                {tab("diff", t("canvasDiff"), { disabled: !before, title: before ? undefined : t("canvasNoDiff") })}
                {tab("console", t("canvasConsole"), { badge: faults })}
              </div>
              <span className="cvp-spacer" />
              {view === "code" && writing && (
                <span className="cvp-doing">
                  <span className="going">{t("canvasScanning")}</span>
                </span>
              )}
              {counts && (
                <span className="cvp-diffstat">
                  <span className="plus">+{counts.added}</span> <span className="minus">−{counts.removed}</span>
                </span>
              )}
              {view === "code" &&
                (editing ? (
                  <>
                    <button className="cvp-btn" onClick={() => void leaveEdit()}>
                      {t("cancel")}
                    </button>
                    <button className="cvp-btn primary" disabled={!draft.trim() || draft === current.html} title={t("canvasSaveEdit")} onClick={saveEdit}>
                      {t("canvasSave")}
                    </button>
                  </>
                ) : writing ? null : (
                  <button
                    className="cvp-btn"
                    disabled={busy}
                    title={t("canvasEditCodeHint")}
                    onClick={() => setDraft(current.html)}
                  >
                    {t("canvasEditCode")}
                  </button>
                ))}
            </div>

            {view === "talk" ? (
              <CanvasTalk
                versions={versions}
                index={index}
                task={task}
                scan={scan}
                base={baseLines}
                busy={busy}
                held={!!held}
                onSelect={canvas.select}
                onChanges={(i) => {
                  canvas.select(i);
                  // After what turning to another version does to the view.
                  window.setTimeout(() => setView("diff"));
                }}
                onLive={() => setView("code")}
                onGo={canvas.go}
                onDrop={() => {
                  canvas.drop();
                  toComposer();
                }}
                onRetry={canvas.retry}
                onReset={() => void reset()}
                onIdea={(text) => {
                  setInstruction(text);
                  inputRef.current?.focus();
                }}
              />
            ) : view === "console" ? (
              <div className="cvp-code cvp-console">
                {precheckErrs.map((p, i) => (
                  <div key={`pc${i}`} className="cvp-con-row error">
                    <span className="cvp-con-lv">error</span>
                    <span className="cvp-con-text">{p}</span>
                  </div>
                ))}
                {consoleLog.length === 0 && precheckErrs.length === 0 ? (
                  <div className="cvp-scan-note">{t("canvasConsoleEmpty")}</div>
                ) : (
                  consoleLog.map((c, i) => (
                    <div key={i} className={`cvp-con-row ${c.level}`}>
                      <span className="cvp-con-lv">{c.level}</span>
                      {(c.count ?? 1) > 1 && <span className="cvp-con-count">×{c.count}</span>}
                      <span className="cvp-con-text">{c.text}</span>
                    </div>
                  ))
                )}
              </div>
            ) : view === "diff" && before ? (
              <ChangeView key={index} before={before.html} after={current.html} />
            ) : editing ? (
              <CodeEditor value={draft} onChange={setDraft} onSave={saveEdit} boxRef={editorRef} at={hotLine} />
            ) : scan ? (
              <LiveView scan={scan} base={baseLines} />
            ) : (
              <CodeView lines={codeLines} hot={hotLine} onLine={flashLine} boxRef={codeRef} />
            )}

            <footer className="composer">
              <div className="cm-above">
                <div className="cm-above-in">
                  {error && !muted && (!task || stage === "failed") && (
                    <div className="canvas-heal">
                      <div className="canvas-heal-msg">
                        <span>
                          {t("canvasHealMsg")}
                          {errorCount > 1 && <span className="canvas-heal-more">{t("canvasErrMore", { n: errorCount })}</span>}
                        </span>
                        <code title={error.message}>{error.message}</code>
                      </div>
                      <div className="canvas-heal-actions">
                        <button
                          className="canvas-heal-fix"
                          disabled={busy || !!held || editing}
                          onClick={() => {
                            // One click hands the model EVERY current error, not just
                            // the banner's — fixing them one round-trip at a time was
                            // the reported multi-error grind.
                            canvas.fix(
                              buildFixPayload(
                                `${error.message}${error.detail ? ` (${error.detail})` : ""}`,
                                [...precheckErrs, ...consoleLog.filter((c) => c.fault).map((c) => c.text)],
                                lang as "zh" | "en",
                              ),
                            );
                          }}
                        >
                          {t("canvasFixBtn")}
                        </button>
                        <button className="canvas-heal-ghost" onClick={clearError}>
                          {t("canvasIgnore")}
                        </button>
                        <button
                          className="canvas-heal-ghost"
                          onClick={() => {
                            setMuted(true);
                            clearError();
                          }}
                        >
                          {t("canvasMute")}
                        </button>
                      </div>
                    </div>
                  )}
                  <Exit ms={260} collapse>{held && !busy ? <BusyNote dock text={held} /> : null}</Exit>
                </div>
              </div>
              <div className="input-row cbox" onMouseDown={focusBoxText}>
                {selected.length > 0 && (
                  <div className="canvas-selbar">
                    <span className="canvas-selhint">{t("canvasSelHint")}</span>
                    {selected.map((id, i) => (
                      <button key={id} className="canvas-selchip" onClick={() => setSelected((prev) => prev.filter((x) => x !== id))}>
                        <span className="canvas-seltag">{names[i].tag}</span>
                        {names[i].words}
                        <span className="canvas-selx"><Icon name="x" size={9} strokeWidth={2.4} /></span>
                      </button>
                    ))}
                    {selected.length > 1 && (
                      <button className="canvas-selclear" onClick={() => setSelected([])}>
                        {t("canvasSelClear")}
                      </button>
                    )}
                  </div>
                )}
                <textarea
                  ref={inputRef}
                  data-composer
                  rows={1}
                  placeholder={box}
                  value={instruction}
                  disabled={editing}
                  onChange={(e) => setInstruction(e.target.value)}
                  onKeyDown={onKeyDown}
                />
                <div className="cbar">
                  <button
                    type="button"
                    className={`is-bar-btn${inspect ? " on" : ""}`}
                    title={t("canvasInspectHint", { mod: MOD })}
                    aria-label={t("canvasInspect")}
                    aria-pressed={inspect}
                    disabled={editing}
                    onClick={() => setInspect(!inspect)}
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                      <path d="M4 4l7 17 2.5-7.5L21 11z" strokeLinejoin="round" />
                    </svg>
                    <span className="cvp-pick-word">{t("canvasInspect")}</span>
                  </button>
                  <button
                    type="button"
                    className={`is-bar-btn${planFirst ? " on" : ""}`}
                    title={t("canvasPlanFirstHint")}
                    aria-label={t("canvasPlanFirst")}
                    aria-pressed={planFirst}
                    onClick={() => onPlanFirst(!planFirst)}
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                      <path d="M5 6h14M5 12h14M5 18h8" />
                    </svg>
                    <span className="cvp-plan-word">{t("canvasPlanFirst")}</span>
                  </button>
                  <span className="cbar-gap" />
                  {busy ? (
                    <button className="send-btn stop" onClick={stop} title={t("stopTitle")} aria-label={t("stopTitle")}>
                      <IconStop size={20} />
                    </button>
                  ) : (
                    <button
                      className="send-btn"
                      disabled={editing || (!instruction.trim() && !ready) || !!held}
                      onClick={submit}
                      title={t(ready && !instruction.trim() ? "canvasGo" : "canvasSend")}
                      aria-label={t(ready && !instruction.trim() ? "canvasGo" : "canvasSend")}
                    >
                      <IconSendUp size={20} />
                    </button>
                  )}
                </div>
              </div>
            </footer>
          </div>
        </div>
      </div>
    </div>
  );
}
