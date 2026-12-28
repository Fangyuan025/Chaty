//! Browser automation for Code mode, over the Chrome DevTools Protocol (CDP).
//!
//! We spawn the user's installed Chrome headless with a fresh profile and a
//! remote-debugging port, then drive one page target over a raw CDP WebSocket
//! (sync `tungstenite`, no async runtime — the whole browser lives on one
//! dedicated actor thread, mirroring the inference worker's design). The agent
//! gets: navigate, screenshot (→ the vision pipeline), read the JS console /
//! exceptions (the client-side "backend errors" pipeline), click, type, and a
//! general `eval` escape hatch — enough to drive and visually verify a web app,
//! or automate a browsing task for the user.
//!
//! No heavyweight browser crate: CDP is line-oriented JSON over a localhost
//! WebSocket, so `tungstenite` + `serde_json` is all it takes.

use crate::hostenv::HostEnv;
use std::collections::HashMap;
use std::net::TcpStream;
use std::path::PathBuf;
use std::sync::mpsc::{Receiver, Sender};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tungstenite::stream::MaybeTlsStream;
use tungstenite::{connect, Message, WebSocket};

type Ws = WebSocket<MaybeTlsStream<TcpStream>>;

/// One request to the browser actor.
enum BrowserCmd {
    Navigate { url: String, reply: Sender<Result<String, String>> },
    /// Full-page screenshot (auto-scrolls first to trigger lazy content).
    Screenshot { reply: Sender<Result<Vec<u8>, String>> },
    /// Snapshot of just the CURRENT viewport (immediate; for lazy-load pages
    /// the model scrolls then snapshots what's now visible).
    Snapshot { reply: Sender<Result<Vec<u8>, String>> },
    Scroll { to: Option<String>, by: Option<f64>, reply: Sender<Result<String, String>> },
    Eval { expr: String, reply: Sender<Result<String, String>> },
    Click { selector: Option<String>, text: Option<String>, reply: Sender<Result<String, String>> },
    ClickSeq { steps: Vec<(Option<String>, Option<String>)>, reply: Sender<Result<String, String>> },
    Type { selector: Option<String>, label: Option<String>, text: String, reply: Sender<Result<String, String>> },
    TypeSeq { steps: Vec<(Option<String>, Option<String>, String)>, reply: Sender<Result<String, String>> },
    Key { keys: Vec<String>, selector: Option<String>, label: Option<String>, reply: Sender<Result<String, String>> },
    Console { reply: Sender<Result<String, String>> },
    Refresh { reply: Sender<Result<String, String>> },
    Read { selector: Option<String>, reply: Sender<Result<String, String>> },
    /// List / open / switch to / close the browser's tabs.
    Tabs { action: String, index: Option<usize>, url: Option<String>, reply: Sender<Result<String, String>> },
    /// Close one Code session's tabs (`browser_close`, a deleted session) —
    /// and the browser, when no other session has a tab open.
    CloseOwner { owner: String, done: Sender<()> },
    Close(Sender<()>),
}

// Model-visible browser strings pick their language per session (WS2 单语化;
// this module was the one surface that missed the v1.8.5 pass). The
// formatting itself comes from agent.rs's `trf!` — this file used to declare
// `btr!`, a byte-identical second copy of the same three lines.

/// One key press, described the way CDP's `Input.dispatchKeyEvent` wants it.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct KeyStroke {
    /// CDP modifier bitmask: Alt 1, Ctrl 2, Meta 4, Shift 8.
    pub modifiers: u32,
    pub key: String,
    pub code: String,
    pub vk: u32,
    /// The character the press inserts, when it inserts one. Enter needs it to
    /// submit a form; a shortcut like Ctrl+A must NOT carry one, or the page
    /// receives the letter as well as the command.
    pub text: Option<String>,
}

/// Parse `"Enter"`, `"ctrl+a"`, `"Shift+Tab"` into what the protocol needs.
///
/// A table rather than a guess: a key event with the wrong `windowsVirtualKeyCode`
/// is delivered and ignored, which looks exactly like a page that did not
/// respond — the worst failure to debug from the outside.
/// The punctuation keys a shortcut actually asks for, with the `code` and
/// virtual key a US layout gives them.
fn punctuation_key(c: char) -> Option<(&'static str, u32)> {
    Some(match c {
        '+' | '=' => ("Equal", 187),
        '-' | '_' => ("Minus", 189),
        '.' | '>' => ("Period", 190),
        ',' | '<' => ("Comma", 188),
        '/' | '?' => ("Slash", 191),
        ';' | ':' => ("Semicolon", 186),
        '\'' | '"' => ("Quote", 222),
        '[' | '{' => ("BracketLeft", 219),
        ']' | '}' => ("BracketRight", 221),
        '\\' | '|' => ("Backslash", 220),
        '`' | '~' => ("Backquote", 192),
        _ => return None,
    })
}

pub(crate) fn parse_key(spec: &str) -> Option<KeyStroke> {
    let spec = spec.trim();
    if spec.is_empty() {
        return None;
    }
    let mut modifiers = 0u32;
    let mut last = spec;
    // Split on '+' but keep a literal '+' as the key itself ("ctrl++").
    let parts: Vec<&str> = spec.split('+').collect();
    for (i, raw) in parts.iter().enumerate() {
        let p = raw.trim();
        let is_last = i + 1 == parts.len();
        if is_last && !p.is_empty() {
            last = p;
            break;
        }
        match p.to_ascii_lowercase().as_str() {
            "ctrl" | "control" => modifiers |= 2,
            "shift" => modifiers |= 8,
            "alt" | "option" | "opt" => modifiers |= 1,
            "cmd" | "meta" | "command" | "win" | "super" => modifiers |= 4,
            "" => last = "+",  // "ctrl++" — the trailing empty piece means '+'
            _ => return None,  // an unknown modifier is a typo, not a key
        }
    }

    let named = |key: &str, code: &str, vk: u32, text: Option<&str>| {
        Some(KeyStroke {
            modifiers,
            key: key.to_string(),
            code: code.to_string(),
            vk,
            text: text.map(str::to_string),
        })
    };
    match last.to_ascii_lowercase().as_str() {
        // Enter carries "\r": without it a form does not submit, which is the
        // single most common reason to press a key at all.
        "enter" | "return" => named("Enter", "Enter", 13, Some("\r")),
        // Tab carries nothing: it moves focus, and a contenteditable would
        // otherwise receive an actual tab character as well.
        "tab" => named("Tab", "Tab", 9, None),
        "escape" | "esc" => named("Escape", "Escape", 27, None),
        "backspace" | "bksp" => named("Backspace", "Backspace", 8, None),
        "delete" | "del" => named("Delete", "Delete", 46, None),
        "space" | "spacebar" => named(" ", "Space", 32, Some(" ")),
        "arrowup" | "up" => named("ArrowUp", "ArrowUp", 38, None),
        "arrowdown" | "down" => named("ArrowDown", "ArrowDown", 40, None),
        "arrowleft" | "left" => named("ArrowLeft", "ArrowLeft", 37, None),
        "arrowright" | "right" => named("ArrowRight", "ArrowRight", 39, None),
        "home" => named("Home", "Home", 36, None),
        "end" => named("End", "End", 35, None),
        "pageup" | "pgup" => named("PageUp", "PageUp", 33, None),
        "pagedown" | "pgdn" | "pgdown" => named("PageDown", "PageDown", 34, None),
        other => {
            let mut chars = other.chars();
            let c = chars.next()?;
            if chars.next().is_some() {
                return None;  // multi-char and not a name we know
            }
            // Punctuation keys carry a code and a virtual key of their own —
            // without them `ctrl++` (zoom in) was taken apart correctly and
            // then rejected here, the one spelling the splitter above exists
            // for.
            if let Some((code, vk)) = punctuation_key(c) {
                let text = if modifiers & (1 | 2 | 4) != 0 { None } else { Some(c.to_string()) };
                return Some(KeyStroke {
                    modifiers,
                    key: c.to_string(),
                    code: code.to_string(),
                    vk,
                    text,
                });
            }
            if !c.is_ascii_alphanumeric() {
                return None;
            }
            let upper = c.to_ascii_uppercase();
            let code = if c.is_ascii_digit() {
                format!("Digit{upper}")
            } else {
                format!("KeyX").replace('X', &upper.to_string())
            };
            // A letter pressed WITH ctrl/cmd/alt is a command, not typing: no
            // text, or the page gets the character too. Shift alone still types.
            let text = if modifiers & (1 | 2 | 4) != 0 {
                None
            } else if modifiers & 8 != 0 {
                Some(upper.to_string())
            } else {
                Some(c.to_ascii_lowercase().to_string())
            };
            Some(KeyStroke {
                modifiers,
                key: text.clone().unwrap_or_else(|| c.to_ascii_lowercase().to_string()),
                code,
                vk: upper as u32,
                text,
            })
        }
    }
}

/// `fieldName(f)`: what a person would call a field. Its label where the page
/// ties one to it; else the words beside it on the screen, to its left or
/// right above it, which is all a page written in one go often has: a timer
/// page of a 4B's own making said "工作时长 (分钟)" over a bare number box, the
/// list of fields said `number = "25"`, and it tried six names for it.
const FIELD_NAME_JS: &str = r#"function gist(s){return ((s||'')+'').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'');}
  function fieldName(f){
    var F='input:not([type=hidden]),textarea,select,[contenteditable=""],[contenteditable=true]';
    function c(s){return ((s||'')+'').replace(/\s+/g,' ').trim().replace(/[\s:\uFF1A*]+$/,'');}
    function own(e){var k=e.cloneNode(true);[].forEach.call(k.querySelectorAll('input,select,textarea,button,script,style'),function(x){x.remove();});return c(k.textContent);}
    var t=f.labels&&f.labels[0]?own(f.labels[0]):'';if(t)return t.slice(0,60);
    var by=f.getAttribute('aria-labelledby');
    if(by){t=c(by.split(/\s+/).map(function(i){var e=document.getElementById(i);return e?e.textContent:'';}).join(' '));if(t)return t.slice(0,60);}
    t=c(f.getAttribute('aria-label'));if(t)return t.slice(0,60);
    var r=f.getBoundingClientRect(),tick=/^(checkbox|radio)$/.test(f.type||'');
    function box(s){if(s.nodeType===1)return s.getBoundingClientRect();var g=document.createRange();g.selectNodeContents(s);return g.getBoundingClientRect();}
    // Of what stands there, the words in the right place: of a table's head
    // row, the cell over this one.
    function beside(s){
      if(s.nodeType===3)return fits(box(s))?c(s.textContent):'';
      var o=[],w=document.createTreeWalker(s,NodeFilter.SHOW_TEXT);
      while(w.nextNode()){if(c(w.currentNode.textContent)&&fits(box(w.currentNode)))o.push(w.currentNode.textContent);}
      return c(o.join(' '));
    }
    function row(b){return b.bottom>r.top+2&&b.top<r.bottom-2;}
    function fits(b){
      if(b.width<1||b.height<1)return false;
      if(row(b))return b.right<=r.left+4?r.left-b.right<160:tick&&b.left>=r.right-4&&b.left-r.right<40;
      return !tick&&b.bottom<=r.top+4&&r.top-b.bottom<40&&b.left<r.right&&b.right>r.left;
    }
    function look(n,step){
      for(var s=n[step];s;s=s[step]){
        if(s.nodeType!==1&&s.nodeType!==3)continue;
        if(s.nodeType===1&&/^(SCRIPT|STYLE|BUTTON)$/.test(s.tagName))continue;
        if(s.nodeType===1&&(s.matches(F)||s.querySelector(F))){if(row(box(s)))continue;return null;}
        var w=beside(s);
        if(w&&w.length<=60)return w;
      }
      return '';
    }
    for(var n=f,d=0;d<3&&n&&n!==document.body;d++,n=n.parentElement){
      var w=(tick&&look(n,'nextSibling'))||look(n,'previousSibling');
      if(w)return w;
      if(w===null)return '';
    }
    return '';
  }"#;

/// JS that returns a compact list of the page's interactive elements, so the
/// model clicks/types against real visible text rather than guessed selectors.
/// Inputs/textareas/contenteditables also report their CURRENT value, so the
/// model sees what's typed without a screenshot.
const PAGE_DIGEST_JS: &str = r#"(function(){
  __FIELD_NAME__
  function vis(e){var r=e.getBoundingClientRect();if(r.width<2||r.height<2)return false;var s=getComputedStyle(e);return s.visibility!=='hidden'&&s.display!=='none';}
  var out=[];
  // Standard ARIA roles a choice control actually uses — a quiz answer is a
  // [role=radio] far more often than a button, and one that is not listed is
  // one the agent cannot be told about. `[tabindex]` catches the rest: an
  // unlabelled div a site made focusable and clickable. That last one needs
  // cursor:pointer to stay out, or every scroll container joins the list.
  var nodes=document.querySelectorAll("a,button,[role=button],[role=link],[role=menuitem],[role=tab],[role=radio],[role=checkbox],[role=switch],[role=option],[role=menuitemradio],[role=menuitemcheckbox],[role=treeitem],input,textarea,select,summary,[tabindex],[contenteditable=''],[contenteditable=true]");
  var all=[];
  for(var i=0;i<nodes.length;i++){
    var e=nodes[i];if(!vis(e))continue;
    if(!e.matches("a,button,[role],input,textarea,select,summary,[contenteditable=''],[contenteditable=true]")
       && getComputedStyle(e).cursor!=='pointer') continue;
    all.push(e);
  }
  // What is on screen comes first. Taking the first N in document order gave
  // a long page's list to whatever happened to be at the top of the DOM, so a
  // dialog or a card the user just opened — the only thing they can act on —
  // fell off the end.
  var inView=[],off=[];
  for(var i=0;i<all.length;i++){
    var r=all[i].getBoundingClientRect();
    (r.bottom>0&&r.top<innerHeight&&r.right>0&&r.left<innerWidth?inView:off).push(all[i]);
  }
  var ordered=inView.concat(off), CAP=120;
  for(var i=0;i<ordered.length&&out.length<CAP;i++){
    var e=ordered[i];
    var tag=e.tagName.toLowerCase();
    var t=((e.innerText||e.value||e.getAttribute('aria-label')||e.placeholder||'')+'').trim().replace(/\s+/g,' ').slice(0,80);
    // Glyph-only controls (▶ ✕ ☰ …) are unclickable-by-text for a text agent
    // when the page repeats them per row/card — surface the aria-label, which
    // authors write exactly to disambiguate ("Move \"Fix login bug\" right").
    var al=(e.getAttribute('aria-label')||'').trim().replace(/\s+/g,' ');
    if(al&&al!==t&&t.replace(/[^\w一-鿿]/g,'').length<3){t=al.slice(0,80);}
    // State, not just label. A greyed-out submit, a chosen answer, an
    // already-matched tile all read exactly like their untouched selves
    // without this — so an agent clicks a dead control forever, or loses
    // track of what it has already picked.
    var st='';
    if(e.disabled||e.getAttribute('aria-disabled')==='true') st=' __L_DISABLED__';
    else if(e.getAttribute('aria-selected')==='true'||e.getAttribute('aria-checked')==='true'
            ||e.getAttribute('aria-pressed')==='true'||(e.checked===true&&tag==='input')) st=' __L_SELECTED__';
    else if(e.getAttribute('aria-expanded')==='true') st=' __L_EXPANDED__';
    if(e.isContentEditable){ out.push('__L_EDITABLE__: '+(e.getAttribute('aria-label')||e.id||'')+' = "'+((e.innerText||'').trim().replace(/\s+/g,' ').slice(0,120))+'"'); }
    else if(tag==='a'){ if(t) out.push('__L_LINK__: "'+t+'"'+st); }
    else if(tag==='button'||e.type==='submit'||e.type==='button'||/^(button|radio|checkbox|switch|option|tab|menuitem|menuitemradio|menuitemcheckbox|treeitem)$/.test(e.getAttribute('role')||'')||e.hasAttribute('tabindex')){ if(t) out.push('__L_BUTTON__: "'+t+'"'+st); }
    else if(tag==='input'||tag==='textarea'){ var tk=/^(checkbox|radio)$/.test(e.type); var h=fieldName(e)||e.placeholder||e.name||e.id||e.type||'text'; var v=tk?'':(e.value||'').trim().replace(/\s+/g,' ').slice(0,120); out.push('__L_INPUT__ ['+(e.type||'text')+']: '+h+(v?(' = "'+v+'"'):'')+st); }
    else if(tag==='select'){ out.push('__L_SELECT__: '+(fieldName(e)||e.name||e.id||'')+' = "'+((e.options[e.selectedIndex]||{}).text||'')+'"'); }
  }
  if(ordered.length>out.length){ out.push('__L_MORE__ '+(ordered.length-out.length)); }
  return out.length? out.join("\n") : "__L_NONE__";
})()"#;

/// PAGE_DIGEST_JS with its labels in the session language.
fn digest_js() -> String {
    let en = crate::agent::lang_is_en();
    PAGE_DIGEST_JS
        .replace("__FIELD_NAME__", FIELD_NAME_JS)
        .replace("__L_EDITABLE__", if en { "editable" } else { "可编辑区" })
        .replace("__L_LINK__", if en { "link" } else { "链接" })
        .replace("__L_BUTTON__", if en { "button" } else { "按钮" })
        .replace("__L_INPUT__", if en { "input" } else { "输入框" })
        .replace("__L_SELECT__", if en { "select" } else { "下拉" })
        .replace("__L_DISABLED__", if en { "[disabled]" } else { "[已禁用]" })
        .replace("__L_SELECTED__", if en { "[selected]" } else { "[已选中]" })
        .replace("__L_EXPANDED__", if en { "[expanded]" } else { "[已展开]" })
        .replace(
            "__L_MORE__",
            if en {
                "(+ more not listed — scroll to bring them into view:)"
            } else {
                "(还有若干未列出,滚动到视口内即可看到:)"
            },
        )
        .replace(
            "__L_NONE__",
            if en { "(no obvious interactive elements)" } else { "(未发现明显的可交互元素)" },
        )
}

/// JS returning the page's VISIBLE text (what a person / the vision model would
/// read), rendered in document order via innerText (which already respects
/// visibility, display and layout, and de-duplicates container/child text).
/// Blank lines are collapsed and the result is capped by the caller-supplied
/// `__CAP__`. This is the text substitute for a screenshot: dynamically shown
/// content (game rules, validation messages, results) is read as text, so the
/// model never has to screenshot to learn what just appeared.
const PAGE_TEXT_JS: &str = r#"(function(){
  var t='';
  try{ t=(document.body&&document.body.innerText)||''; }catch(e){ t=''; }
  t=t.replace(/[ \t ]+/g,' ').replace(/\n{3,}/g,'\n\n').split('\n').map(function(l){return l.trim();}).join('\n').replace(/\n{3,}/g,'\n\n').trim();
  var cap=__CAP__;
  if(t.length>cap){ t=t.slice(0,cap)+'\n__L_TRUNC__'; }
  return t||'__L_EMPTY__';
})()"#;

/// Separates the parts of a `rich_digest` inside the single string the browser
/// hands back. Control characters, so it cannot collide with page text.
const DIGEST_SEP: &str = "\u{0}\u{1}chaty\u{1}\u{0}";
/// The same sentinel spelled for a JavaScript string literal.
const SEP_JS: &str = "\\u0000\\u0001chaty\\u0001\\u0000";

/// PAGE_TEXT_JS with the cap substituted and notes in the session language.
fn page_text_js(cap: usize) -> String {
    let en = crate::agent::lang_is_en();
    PAGE_TEXT_JS
        .replace("__CAP__", &cap.to_string())
        .replace("__L_TRUNC__", if en { "…(text truncated)" } else { "…(文字过长已截断)" })
        .replace("__L_EMPTY__", if en { "(no visible text)" } else { "(页面无可见文字)" })
}

/// Watch for asynchronous page work so an action's result digest reflects what
/// the page became, not what it was. Without this, an AJAX form submit returns
/// the OLD page (the form, no "Thank you") because `readyState` never left
/// "complete" — the model concludes the submit failed and clicks again, posting
/// duplicates. Patches fetch/XHR to count in-flight requests and watches DOM
/// mutations for a quiet period. Idempotent; re-installed after navigation
/// (the patch dies with the document).
const SETTLE_INSTALL_JS: &str = r#"(function(){
  if(window.__chatyWatch)return 'ok';
  var w={pending:0,last:Date.now(),n:0};
  window.__chatyWatch=w;
  function touch(){w.last=Date.now();w.n++;}
  try{
    var of=window.fetch;
    if(of){window.fetch=function(){w.pending++;touch();
      var p=of.apply(this,arguments);
      try{return p.then(function(r){w.pending--;touch();return r;},
                        function(e){w.pending--;touch();throw e;});}
      catch(e){w.pending--;touch();return p;}};}
  }catch(e){}
  try{
    var os=XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send=function(){w.pending++;touch();
      this.addEventListener('loadend',function(){w.pending--;touch();});
      return os.apply(this,arguments);};
  }catch(e){}
  try{
    // attributes matter: real sites reveal a success banner with
    // `el.style.display='block'` or a class toggle, which changes NO text
    // nodes — without attribute mutations we'd call the page "unchanged".
    new MutationObserver(touch).observe(document.documentElement,
      {subtree:true,childList:true,characterData:true,attributes:true,
       attributeFilter:['style','class','hidden','aria-hidden','disabled','value']});
  }catch(e){}
  return 'ok';
})()"#;

/// Returns "<in-flight requests>:<ms since last change>:<change counter>", or
/// "none" when the watcher isn't installed (fresh document — caller reinstalls).
const SETTLE_POLL_JS: &str = r#"(function(){
  var w=window.__chatyWatch;
  if(!w)return 'none';
  return w.pending+':'+(Date.now()-w.last)+':'+w.n;
})()"#;

/// Text of the region around the element the agent last clicked or typed into.
/// A long page's visible text is capped from the TOP, so anything that appears
/// next to the control — a form's success banner, an inline error, a cart total
/// — falls outside the window and the agent concludes nothing happened. (Real
/// report: a contact form near the bottom of a long single-page site revealed
/// "Thank you" on success; the agent never saw it and kept submitting.)
const NEAR_TEXT_JS: &str = r#"(function(){
  var el=window.__chatyLast;
  if(!el||!el.isConnected)return '';
  var box=el.closest('form,[role=dialog],dialog,section,article,main')||el.parentElement;
  for(var i=0;i<3&&box&&((box.innerText||'').trim().length<40)&&box.parentElement;i++){
    box=box.parentElement; // tiny wrapper — widen until there's something to read
  }
  if(!box)return '';
  var t=(box.innerText||'').replace(/[ \t ]+/g,' ').split('\n')
        .map(function(l){return l.trim();}).filter(function(l,i,a){return l||a[i-1];})
        .join('\n').trim();
  var cap=__NEARCAP__;
  if(t.length>cap)t=t.slice(0,cap)+'…';
  return t;
})()"#;

/// Why did a click do nothing? The most common answer on real sites is native
/// form validation: `required` / `type=email` fields block submission before
/// any handler runs, and the browser's own bubble is invisible to both the
/// page text and the element list — the agent sees an unchanged page, assumes
/// the click missed, and clicks forever. Report the blocking fields instead.
/// Scoped to the form containing the element the agent just used, so a click on
/// an unrelated link never reports someone else's empty field.
const FORM_BLOCKERS_JS: &str = r#"(function(){
  var out=[];
  try{
    var el=window.__chatyLast;
    if(!el||!el.isConnected)return '';
    // Only a control that SUBMITS can be blocked by validation. Clicking a
    // checkbox or a plain button inside a half-filled form is not blocked, and
    // saying "the submit never fired" there would be a lie.
    var tag=(el.tagName||'').toUpperCase(), ty=(el.getAttribute('type')||'').toLowerCase();
    var submits=(tag==='BUTTON'&&(ty===''||ty==='submit'))||
                (tag==='INPUT'&&(ty==='submit'||ty==='image'));
    if(!submits)return '';
    if(el.hasAttribute('formnovalidate'))return '';
    var f=el.closest&&el.closest('form');
    // novalidate forms validate in JS, if at all — the browser lets them submit.
    if(!f||f.noValidate)return '';
    if(typeof f.checkValidity!=='function'||f.checkValidity())return '';
    var fields=[].slice.call(f.querySelectorAll('input,select,textarea'));
    for(var j=0;j<fields.length&&out.length<8;j++){
      var x=fields[j];
      if(x.disabled||x.type==='hidden')continue;
      if(x.willValidate===false||x.checkValidity())continue;
      var name=(x.labels&&x.labels[0]&&x.labels[0].innerText)||x.placeholder||
               x.getAttribute('aria-label')||x.name||x.id||x.type;
      out.push(((name+'')).trim().replace(/\s+/g,' ').slice(0,40)+': '+
               (x.validationMessage||'invalid'));
    }
  }catch(e){}
  return out.join(' | ');
})()"#;

/// Auto-scroll through the whole page (triggering lazy-loaded content) and
/// return to the top — run before a full-page screenshot. Resolves a promise so
/// `Runtime.evaluate` with awaitPromise waits for it.
const AUTOSCROLL_JS: &str = r#"new Promise(function(done){
  var y=0,h=document.body.scrollHeight,step=Math.max(200,window.innerHeight*0.9),ticks=0;
  var timer=setInterval(function(){
    window.scrollTo(0,y);y+=step;ticks++;
    if(y>=document.body.scrollHeight||ticks>40){clearInterval(timer);window.scrollTo(0,0);setTimeout(done,200);}
  },50);
})"#;

/// Freeze CSS motion at its END state before a full-page capture: reveal-on-
/// scroll pages (IntersectionObserver + transition) raced the shot — the
/// autoscroll passes a 6-screen page in ~0.4s, every staggered 0.5-0.8s
/// transition is mid-flight or unstarted, and whole sections captured BLANK
/// (owner walkthrough: the Hello-Kitty featured-products grid photographed
/// empty; the model faithfully reported products that "weren't there").
/// Zeroing durations makes any triggered reveal land instantly; idempotent.
const FREEZE_ANIMATIONS_JS: &str = r#"(function(){
  if(document.getElementById('__chaty_freeze'))return 'ok';
  var s=document.createElement('style');s.id='__chaty_freeze';
  s.textContent='*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;transition-duration:0s!important;transition-delay:0s!important}';
  (document.head||document.documentElement).appendChild(s);return 'ok';
})()"#;

/// Process-wide handle to the browser actor thread. Lazily started.
/// The live actor's handle, tagged with which actor installed it. The tag is
/// what makes teardown safe: an actor that exits must forget ITS OWN handle
/// and never a successor's.
static BROWSER: Mutex<Option<(u64, Sender<BrowserCmd>)>> = Mutex::new(None);
/// Hands out actor tags. Wraps after 2^64 actors, which is not a concern.
static ACTOR_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
/// Persistent profile dir for the interactive browser (set once at startup, so
/// the user's logins survive across runs). `None` → throwaway profile (tests).
static PROFILE_DIR: Mutex<Option<PathBuf>> = Mutex::new(None);

/// Point the interactive browser at a persistent profile directory so cookies /
/// logins persist. Called once from app setup with the app-data path.
pub fn set_profile_dir(dir: PathBuf) {
    *PROFILE_DIR.lock().unwrap() = Some(dir);
}

/// User preference: run the agent's interactive browser hidden (headless).
/// Settings → Code. Toggling it while a browser is open closes that browser so
/// the next tool call relaunches in the mode the user just picked — otherwise
/// the setting looked ignored until the session ended.
static HEADLESS_PREF: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
pub fn set_headless(on: bool) {
    let was = HEADLESS_PREF.swap(on, std::sync::atomic::Ordering::Relaxed);
    if was != on {
        shutdown();
    }
}
/// PID of the launched Chrome, for a synchronous kill at app exit (the exit
/// handler `_exit()`s to dodge a ggml teardown crash, skipping destructors, so
/// the browser child would otherwise be orphaned).
static CHROME_PID: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

/// Kill the launched Chrome immediately by PID. Safe to call from the exit
/// handler (does not touch the actor thread or run destructors).
pub fn kill_now() {
    let pid = CHROME_PID.swap(0, std::sync::atomic::Ordering::SeqCst);
    if pid != 0 {
        #[cfg(unix)]
        unsafe {
            libc::kill(pid as i32, libc::SIGKILL);
        }
        #[cfg(windows)]
        {
            let mut cmd = std::process::Command::new("taskkill");
            cmd.args(["/PID", &pid.to_string(), "/T", "/F"]);
            let _ = crate::agent::hide_console(&mut cmd).output();
        }
    }
}

/// Profile dirs under `root` whose creator process is gone. The dir name is
/// `chaty-cdp-<creator pid>-<nanos>` (tempdir::Guard), so liveness of that
/// pid decides ownership — a concurrent Chaty/headless keeps its own.
fn orphan_cdp_dirs(root: &std::path::Path) -> Vec<std::path::PathBuf> {
    let Ok(rd) = std::fs::read_dir(root) else { return Vec::new() };
    rd.flatten()
        .filter(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            let Some(rest) = name.strip_prefix("chaty-cdp-") else { return false };
            // Unparsable pid = malformed debris → orphan.
            rest.split('-').next().and_then(|s| s.parse::<u32>().ok()).is_none_or(|pid| !pid_alive(pid))
        })
        .map(|e| e.path())
        .collect()
}

#[cfg(unix)]
fn pid_alive(pid: u32) -> bool {
    // Creators are always our own uid, so ESRCH is the only "gone" signal;
    // EPERM would mean someone else's process — never ours — count it alive.
    if unsafe { libc::kill(pid as libc::pid_t, 0) } == 0 {
        return true;
    }
    std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}
#[cfg(windows)]
fn pid_alive(pid: u32) -> bool {
    let mut cmd = std::process::Command::new("tasklist");
    cmd.args(["/FI", &format!("PID eq {pid}"), "/NH", "/FO", "CSV"]);
    crate::agent::hide_console(&mut cmd)
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).contains(&format!(",\"{pid}\"")))
        .unwrap_or(true) // can't tell ⇒ assume alive, never kill blind
}

/// Startup sweep for browsers that outlived their Chaty. Every exit path
/// that skips destructors — the `_exit()` in the app's exit handler, a
/// SIGKILLed bench bridge, a crash — leaves the headless Chrome tree running
/// and its profile dir behind (16 helpers + 14 dirs stood on the author's
/// machine the day this was written). Kill by profile path, then remove.
pub fn sweep_orphan_browsers() {
    for dir in orphan_cdp_dirs(&std::env::temp_dir()) {
        #[cfg(unix)]
        {
            let pat = dir.to_string_lossy().to_string();
            let _ = std::process::Command::new("pkill").host_env().args(["-9", "-f", &pat]).status();
        }
        // Windows: no safe kill-by-cmdline; a live Chrome holds the profile
        // lock so the remove fails and the dir simply waits for the next try.
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// PIDs of browsers currently holding `profile` as their user-data-dir.
///
/// Chrome records its debugging endpoint inside the profile, which is how a
/// leftover browser is normally found again — but that file is gone whenever
/// the browser exited uncleanly, or an older build of this app deleted it on
/// the way to a launch that could never succeed. The process list still knows.
#[cfg(unix)]
fn browsers_holding(profile: &std::path::Path) -> Vec<u32> {
    let needle = format!("--user-data-dir={}", profile.display());
    let Ok(out) = std::process::Command::new("ps").host_env().args(["-Ao", "pid,args"]).output() else {
        return Vec::new();
    };
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter(|l| l.contains(&needle) && !l.contains("--type="))
        .filter_map(|l| l.split_whitespace().next()?.parse().ok())
        .collect()
}
#[cfg(not(unix))]
fn browsers_holding(_profile: &std::path::Path) -> Vec<u32> {
    // No safe way to match a command line here; the timeout message explains
    // the situation instead.
    Vec::new()
}

/// Candidate Chrome/Chromium executables by platform.
fn chrome_path() -> Option<PathBuf> {
    #[cfg_attr(not(target_os = "windows"), allow(unused_mut))]
    let mut candidates: Vec<String> = if cfg!(target_os = "macos") {
        [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Chromium.app/Contents/MacOS/Chromium",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
            "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
        ]
        .map(String::from)
        .to_vec()
    } else if cfg!(target_os = "windows") {
        [
            r"C:\Program Files\Google\Chrome\Application\chrome.exe",
            r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
            r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
            r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
            r"C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe",
        ]
        .map(String::from)
        .to_vec()
    } else {
        ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]
            .map(String::from)
            .to_vec()
    };
    // Windows per-user installs (Chrome's default for non-admin setups) live
    // under %LOCALAPPDATA% — a very common miss on personal machines.
    #[cfg(target_os = "windows")]
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        candidates.insert(0, format!(r"{local}\Google\Chrome\Application\chrome.exe"));
        candidates.push(format!(r"{local}\Chromium\Application\chrome.exe"));
        candidates.push(format!(r"{local}\BraveSoftware\Brave-Browser\Application\brave.exe"));
    }
    for c in &candidates {
        let p = PathBuf::from(c);
        if p.exists() {
            return Some(p);
        }
        // bare name on PATH (Linux)
        if !c.contains('/') && !c.contains('\\') {
            if let Ok(out) = std::process::Command::new("which").host_env().arg(c).output() {
                if out.status.success() {
                    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
                    if !s.is_empty() {
                        return Some(PathBuf::from(s));
                    }
                }
            }
        }
    }
    None
}

/// Test-only: is a browser available? (chrome_path is private.)
#[cfg(test)]
pub fn chrome_path_pub() -> Option<PathBuf> { chrome_path() }

/// Clears the cached sender when the actor thread leaves, by any route — but
/// only if the cache still holds THIS actor's handle.
///
/// Clearing unconditionally is a race with a fatal shape: a closed browser's
/// actor finishes its teardown a moment after the next one has already been
/// launched and cached, and wipes the newcomer's handle. Nothing detects that,
/// because the sender still works — so every later call built a whole new
/// browser, ran one command in it, and lost it again. What the user saw was
/// browsing dying permanently after a single `browser_close`: navigation
/// reported success while every page read came back blank, since the read
/// happened in a brand-new window that had never been navigated anywhere.
struct ForgetOnExit(u64);
impl Drop for ForgetOnExit {
    fn drop(&mut self) {
        if let Ok(mut guard) = BROWSER.lock() {
            if guard.as_ref().is_some_and(|(id, _)| *id == self.0) {
                *guard = None;
            }
        }
    }
}

/// Ensure the actor is running; returns a sender to talk to it.
fn ensure() -> Result<Sender<BrowserCmd>, String> {
    let mut guard = BROWSER.lock().unwrap();
    if let Some((_, tx)) = guard.as_ref() {
        return Ok(tx.clone());
    }
    let id = ACTOR_SEQ.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    let (tx, rx) = std::sync::mpsc::channel::<BrowserCmd>();
    let (init_tx, init_rx) = std::sync::mpsc::channel::<Result<(), String>>();
    std::thread::Builder::new()
        .name("chaty-browser".into())
        .spawn(move || {
            // Whatever ends the actor — a clean Close, a failure, or a panic —
            // takes the handle it was reached through with it. A sender left
            // behind by a dead actor is not detectably dead: every later call
            // fails on the send, the handle stays cached, and the browser is
            // gone for the rest of the session with nothing to relaunch it.
            let _forget = ForgetOnExit(id);
            actor(rx, init_tx)
        })
        .map_err(|e| trf!("无法启动浏览器线程:{}", "failed to start the browser thread: {}", e))?;
    match init_rx.recv() {
        Ok(Ok(())) => {
            *guard = Some((id, tx.clone()));
            Ok(tx)
        }
        Ok(Err(e)) => Err(e),
        Err(_) => Err(trf!("浏览器线程初始化失败", "the browser thread failed to initialize")),
    }
}

/// Drop the actor (kills Chrome). Called on workspace switch / app teardown.
pub fn shutdown() {
    let Some((_, tx)) = BROWSER.lock().unwrap().take() else { return };
    // Wait for Chrome to actually be gone. Returning while it is still dying
    // meant the next navigate launched a second Chrome on the SAME profile
    // directory — and a second Chrome hands its command line to the instance
    // that already owns the profile and exits, so what we attached to was a
    // browser on its way out: a blank page, and every page after it blank too,
    // for the rest of the run. One close used to end browsing for good.
    let (done, wait) = std::sync::mpsc::channel();
    if tx.send(BrowserCmd::Close(done)).is_ok() {
        // Bounded: a wedged actor must not hang the caller.
        let _ = wait.recv_timeout(Duration::from_secs(5));
    }
}

/// Does an error mean the CDP session/browser is gone (user closed the window,
/// Chrome quit)? Such commands are retried against a freshly relaunched browser.
/// Our own timeouts are worded in the user's language: both wordings count.
fn is_dead_session(e: &str) -> bool {
    let e = e.to_lowercase();
    e.contains("cdp 响应超时")
        || e.contains("cdp 读取超时")
        || e.contains("cdp 读取失败")
        || e.contains("cdp 初始化超时")
        || e.contains("cdp 发送失败")
        || e.contains("session with given id not found")
        || e.contains("connection closed")
        || e.contains("cdp read")
        || e.contains("cdp send")
        || e.contains("timed out")
        || e.contains("target closed")
        || e.contains("no target")
        || e.contains("inspected target")
        || e.contains("cannot find context")
}

/// The Chrome-owning actor: launches the browser, attaches to one page, then
/// serves commands until told to close (or the channel drops). Auto-recovers by
/// relaunching if the user manually closes the window mid-session.
fn actor(rx: Receiver<BrowserCmd>, init: Sender<Result<(), String>>) {
    // Foreground (headful) by default so the user WATCHES the agent drive the
    // browser; tests / headless envs set CHATY_BROWSER_HEADLESS, and the user
    // can prefer a hidden browser in Settings → Code.
    let headless = std::env::var("CHATY_BROWSER_HEADLESS").is_ok()
        || HEADLESS_PREF.load(std::sync::atomic::Ordering::Relaxed);
    let mut session = match BrowserSession::launch(headless, true) {
        Ok(s) => s,
        Err(e) => {
            let _ = init.send(Err(e));
            return;
        }
    };
    let _ = init.send(Ok(()));

    // Run `f`; if it fails because the browser is gone (or the child has
    // exited), relaunch a fresh session and retry once.
    fn run<T>(
        session: &mut BrowserSession,
        headless: bool,
        owner: &str,
        mut f: impl FnMut(&mut BrowserSession) -> Result<T, String>,
    ) -> Result<T, String> {
        // An adopted browser has no process of ours to check; if it has gone
        // away, the command below fails and the CDP error says so.
        let dead = session
            .child
            .as_mut()
            .map(|c| c.try_wait().map(|s| s.is_some()).unwrap_or(true))
            .unwrap_or(false);
        if !dead {
            // On the tabs of the Code session that asked.
            let r = session.activate_owner(owner).and_then(|_| f(session));
            match r {
                Ok(v) => return Ok(v),
                Err(e) if !is_dead_session(&e) => return Err(e),
                Err(_) => {} // fall through to relaunch + retry
            }
        }
        session.kill();
        *session = BrowserSession::launch(headless, true)?;
        session.activate_owner(owner)?;
        f(session)
    }

    // Text-returning interactions carry any NEW error-class console lines —
    // the model shouldn't have to remember to ask whether the page it just
    // touched blew up. Cursor-based: each line rides along exactly once.
    // Screenshot/snapshot (image payloads) and browser_console (the explicit
    // full view) stay untouched.
    fn with_console_errors(
        session: &mut BrowserSession,
        r: Result<String, String>,
    ) -> Result<String, String> {
        let mut text = r?;
        // Always advance the cursor (mark lines as seen), but only ATTACH on
        // pages the developer owns — localhost / local files. On someone
        // else's website the console is third-party noise; it stays available
        // via an explicit browser_console call.
        let mut errs = session.unsurfaced_errors();
        if !BrowserSession::is_local_page_url(&session.current_url) {
            return Ok(text);
        }
        if errs.is_empty() {
            return Ok(text);
        }
        if errs.len() > 8 {
            let dropped = errs.len() - 8;
            errs.drain(..dropped);
            errs.insert(0, trf!("(另有 {dropped} 条更早的报错)", "({dropped} earlier errors omitted)"));
        }
        let mut block = errs.join("\n");
        if block.len() > 1500 {
            let cut = block.len() - 1500;
            block = block[block.char_indices().map(|(i, _)| i).find(|&i| i >= cut).unwrap_or(0)..].to_string();
        }
        // A dialog fired by the page (alert after a click, confirm on submit)
        // is expected behavior, not an error — labeling it "报错" sent the
        // model (and the user) hunting for a bug that isn't there.
        let has_error = errs.iter().any(|l| !l.starts_with("[dialog]"));
        let has_dialog = errs.iter().any(|l| l.starts_with("[dialog]"));
        let head = if has_error && has_dialog {
            trf!(
                "\n\n[console] 页面在这次操作前后新增的报错与弹窗(自动附带):\n",
                "\n\n[console] page errors and dialogs since the last action (auto-attached):\n"
            )
        } else if has_dialog {
            trf!(
                "\n\n[console] 页面弹窗(已自动处理,附带告知,非报错):\n",
                "\n\n[console] page dialog (auto-handled, attached for awareness — not an error):\n"
            )
        } else {
            trf!(
                "\n\n[console] 页面在这次操作前后新增的报错(自动附带):\n",
                "\n\n[console] page errors since the last action (auto-attached):\n"
            )
        };
        text.push_str(&head);
        text.push_str(&block);
        Ok(text)
    }

    while let Ok(cmd) = rx.recv() {
        let owner = crate::agent::current_session_id();
        let owner = owner.as_str();
        match cmd {
            BrowserCmd::Navigate { url, reply } => {
                let r = run(&mut session, headless, owner, |s| s.navigate(&url));
                let _ = reply.send(with_console_errors(&mut session, r));
            }
            BrowserCmd::Screenshot { reply } => {
                let r = run(&mut session, headless, owner, |s| {
                    if !page_loaded(&s.current_url) {
                        return Err(no_page_error());
                    }
                    s.screenshot()
                });
                let _ = reply.send(r);
            }
            BrowserCmd::Snapshot { reply } => {
                let r = run(&mut session, headless, owner, |s| {
                    if !page_loaded(&s.current_url) {
                        return Err(no_page_error());
                    }
                    s.snapshot()
                });
                let _ = reply.send(r);
            }
            BrowserCmd::Scroll { to, by, reply } => {
                let r = run(&mut session, headless, owner, |s| s.scroll(to.as_deref(), by));
                let _ = reply.send(with_console_errors(&mut session, r));
            }
            BrowserCmd::Eval { expr, reply } => {
                let r = run(&mut session, headless, owner, |s| s.eval_user(&expr));
                let _ = reply.send(with_console_errors(&mut session, r));
            }
            BrowserCmd::Click { selector, text, reply } => {
                let r = run(&mut session, headless, owner, |s| {
                    let before: Vec<String> = s.page_tabs()?.into_iter().map(|t| t.0).collect();
                    let done = s.click(selector.as_deref(), text.as_deref())?;
                    s.follow_new_tab(&before, done)
                });
                let _ = reply.send(with_console_errors(&mut session, r));
            }
            BrowserCmd::ClickSeq { steps, reply } => {
                let r = run(&mut session, headless, owner, |s| {
                    let before: Vec<String> = s.page_tabs()?.into_iter().map(|t| t.0).collect();
                    let done = s.click_seq(&steps)?;
                    s.follow_new_tab(&before, done)
                });
                let _ = reply.send(with_console_errors(&mut session, r));
            }
            BrowserCmd::Tabs { action, index, url, reply } => {
                let r = run(&mut session, headless, owner, |s| s.tabs(&action, index, url.as_deref()));
                let _ = reply.send(with_console_errors(&mut session, r));
            }
            BrowserCmd::CloseOwner { owner: closing, done } => {
                // The browser itself goes when no other session has a tab.
                if !session.close_owner(&closing).unwrap_or(false) {
                    session.kill();
                    let _ = done.send(());
                    return;
                }
                let _ = done.send(());
            }
            BrowserCmd::Key { keys, selector, label, reply } => {
                let r = run(&mut session, headless, owner, |s| {
                    s.press_keys(&keys, selector.as_deref(), label.as_deref())
                });
                let _ = reply.send(with_console_errors(&mut session, r));
            }
            BrowserCmd::Type { selector, label, text, reply } => {
                let r = run(&mut session, headless, owner, |s| s.type_text(selector.as_deref(), &text, label.as_deref()));
                let _ = reply.send(with_console_errors(&mut session, r));
            }
            BrowserCmd::TypeSeq { steps, reply } => {
                let r = run(&mut session, headless, owner, |s| s.type_seq(&steps));
                let _ = reply.send(with_console_errors(&mut session, r));
            }
            BrowserCmd::Refresh { reply } => {
                let r = run(&mut session, headless, owner, |s| s.refresh());
                let _ = reply.send(with_console_errors(&mut session, r));
            }
            BrowserCmd::Console { reply } => {
                let _ = reply.send(run(&mut session, headless, owner, |s| Ok(s.drain_console())));
            }
            BrowserCmd::Read { selector, reply } => {
                let r = match selector.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    Some(sel) => run(&mut session, headless, owner, |s| s.read_selector(sel)),
                    None => run(&mut session, headless, owner, |s| s.rich_digest(12000)),
                };
                let _ = reply.send(with_console_errors(&mut session, r));
            }
            BrowserCmd::Close(done) => {
                session.kill();
                let _ = done.send(());
                return;
            }
        }
    }
    session.kill();
}

/// A launched Chrome + an attached page session over one CDP WebSocket.
/// Console lines kept for `browser_console`. Enough to hold a page's whole
/// startup noise plus the error that matters, bounded so a chatty page cannot
/// grow the buffer without limit across a long session.
const CONSOLE_KEEP: usize = 400;

struct BrowserSession {
    /// `None` when this session ADOPTED a browser someone else started —
    /// there is no process of ours to wait on or signal.
    child: Option<std::process::Child>,
    ws: Ws,
    session_id: String,
    next_id: i64,
    /// Buffered console API calls + exceptions since the last `drain_console`.
    console: Vec<String>,
    /// How many buffered lines were already auto-attached to an interaction
    /// result (the cursor keeps repeats out; `drain_console` resets it).
    surfaced: usize,
    /// Sessions that attached while we were pumping — cross-origin iframes,
    /// popups, workers. Each needs Runtime/Log enabled before it reports
    /// anything, and that call cannot be made from inside the pump loop, so
    /// they queue here and are drained after it.
    pending_sessions: Vec<String>,
    /// What intercepted the last click that never reached its target, so the
    /// error can name the overlay instead of just saying the click failed.
    last_click_blocker: Option<String>,
    /// Main-frame URL, kept fresh by navigate() and Page.frameNavigated —
    /// gates console auto-attach to LOCAL pages only (real websites are full
    /// of third-party console noise the model must not drown in).
    current_url: String,
    /// The tab `session_id` drives, and the tabs of the Code session it drives
    /// them for, in the order first seen — the numbers `browser_tabs` shows,
    /// stable while tabs come and go.
    target_id: String,
    tab_order: Vec<String>,
    /// Which Code session these tabs are, and every other session's tabs and
    /// the tab it was on. A session sees, lists and drives only its own: one
    /// session's browsing no longer carried on in the page another left, nor
    /// reached into its tabs.
    owner: String,
    parked: HashMap<String, (Vec<String>, String)>,
    /// Tabs open before this session attached — what a browser adopted from
    /// an earlier run had open. Nobody's: never listed, never driven, never
    /// counted as a session's.
    foreign: Vec<String>,
    /// Page sessions attached to a tab by us, by target: a tab switched back
    /// to keeps the session, and the domains enabled on it.
    own_sessions: HashMap<String, String>,
    /// Every attached session → the session it was attached under (`None` at
    /// the browser level). A session at or under the tab's own is that tab —
    /// its iframes, its workers — and only those report into its console.
    session_parent: HashMap<String, Option<String>>,
    /// Throwaway profile guard (deletes on drop); `None` for a persistent profile.
    _profile: Option<tempdir::Guard>,
}

impl BrowserSession {
    /// `track_pid`: register the child in CHROME_PID for exit-time cleanup (the
    /// shared interactive browser); one-shot headless captures pass false.
    fn launch(headless: bool, track_pid: bool) -> Result<Self, String> {
        Self::launch_once(headless, track_pid, true)
    }

    /// `may_recover` is false on the retry, so a browser that cannot be
    /// cleared reports the failure instead of looping.
    fn launch_once(headless: bool, track_pid: bool, may_recover: bool) -> Result<Self, String> {
        let exe = chrome_path().ok_or(
            trf!("未找到 Chrome/Chromium,请先安装 Chrome", "No Chrome/Chromium found — install Google Chrome."),
        )?;
        // The interactive browser (track_pid) uses a PERSISTENT profile so the
        // user's logins survive across runs; one-shot captures use a throwaway.
        let persistent = if track_pid { PROFILE_DIR.lock().unwrap().clone() } else { None };
        let (profile_path, _guard) = match persistent {
            Some(dir) => {
                std::fs::create_dir_all(&dir).ok();
                (dir, None)
            }
            None => {
                let g = tempdir::Guard::new("chaty-cdp");
                (g.path().to_path_buf(), Some(g))
            }
        };
        let port_file = profile_path.join("DevToolsActivePort");
        // A browser of ours may STILL BE OPEN on this profile — the app was
        // force-quit, crashed, or reloaded in dev while its window stayed up.
        // Chrome will not start a second browser on one profile: the new
        // process hands its command line to the one already there and exits,
        // so the launch below would wait out its deadline for a port that
        // never appears, and browsing would stay broken until the user hunted
        // down the stray window themselves. If the endpoint from last time
        // still answers, that browser is ours to drive.
        let adopted = std::fs::read_to_string(&port_file).ok().and_then(|c| {
            let mut lines = c.lines();
            let port = lines.next()?.trim().parse::<u16>().ok()?;
            let path = lines.next()?.trim().to_string();
            connect(&format!("ws://127.0.0.1:{port}{path}")).ok().map(|(ws, _)| ws)
        });
        // Chrome only writes DevToolsActivePort AFTER init; a stale one from a
        // previous run of a persistent profile would be read as the wrong port.
        if adopted.is_none() {
            let _ = std::fs::remove_file(&port_file);
        }

        let mut cmd = std::process::Command::new(&exe);
        cmd.host_env();
        if headless {
            cmd.arg("--headless=new").arg("--hide-scrollbars");
        } else {
            // Bring the automation window to the front so it's clearly visible.
            cmd.arg("--new-window").arg("--start-maximized");
        }
        let spawn_one = |cmd: &mut std::process::Command| cmd
            .arg("--remote-debugging-port=0")
            .arg(format!("--user-data-dir={}", profile_path.display()))
            .arg("--no-first-run")
            .arg("--no-default-browser-check")
            // Crisp captures (2× device pixels) for both the screenshot the model
            // reads and the preview the user opens.
            .arg("--force-device-scale-factor=2")
            .arg("--window-size=1280,900")
            .arg("--disable-background-networking")
            // New-headless Chrome (≥~150) parks frame production on static /
            // occluded pages; a later Page.captureScreenshot then waits for a
            // frame that never comes, times out, and the dead-session
            // recovery relaunches into a blank tab. The standard automation
            // trio (same defaults Puppeteer ships) keeps frames alive.
            .arg("--disable-background-timer-throttling")
            .arg("--disable-backgrounding-occluded-windows")
            .arg("--disable-renderer-backgrounding")
            .arg("about:blank")
            .stderr(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .spawn();

        let (mut ws, child) = match adopted {
            Some(ws) => (ws, None),
            None => {
                let mut child = spawn_one(&mut cmd)
                    .map_err(|e| trf!("启动 Chrome 失败:{e}", "failed to launch Chrome: {e}"))?;
                if track_pid {
                    CHROME_PID.store(child.id(), std::sync::atomic::Ordering::SeqCst);
                }
                // Chrome writes ws endpoint info to <profile>/DevToolsActivePort:
                // line 1 = port, line 2 = /devtools/browser/<uuid>.
                let deadline = Instant::now() + Duration::from_secs(15);
                let (port, ws_path) = loop {
                    if Instant::now() > deadline {
                        let _ = child.kill();
                        let _ = child.wait();
                        // A browser already owning this profile is the reason
                        // this happens: ours never really started — Chrome
                        // handed our command line to the one already there and
                        // exited. Close that one and take the profile back,
                        // rather than leaving the user with a browser that can
                        // never open again.
                        let stray = browsers_holding(&profile_path);
                        if may_recover && !stray.is_empty() {
                            for pid in &stray {
                                // TERM, not KILL: it gets to save its session.
                                let _ = std::process::Command::new("kill")
                                    .args(["-TERM", &pid.to_string()])
                                    .status();
                            }
                            let gone = Instant::now() + Duration::from_secs(6);
                            while Instant::now() < gone
                                && !browsers_holding(&profile_path).is_empty()
                            {
                                std::thread::sleep(Duration::from_millis(120));
                            }
                            return Self::launch_once(headless, track_pid, false);
                        }
                        return Err(trf!(
                            "Chrome 未在预期时间内就绪。多半是另一个 Chrome 正占着同一个浏览器数据目录({});关掉那个窗口再试。",
                            "Chrome did not become ready in time. Most likely another Chrome already has this browser profile open ({}) — close that window and try again.",
                            profile_path.display()
                        ));
                    }
                    if let Ok(content) = std::fs::read_to_string(&port_file) {
                        let mut lines = content.lines();
                        if let (Some(p), Some(path)) = (lines.next(), lines.next()) {
                            if let Ok(port) = p.trim().parse::<u16>() {
                                break (port, path.trim().to_string());
                            }
                        }
                    }
                    std::thread::sleep(Duration::from_millis(60));
                };
                // Connect to the browser-level endpoint, open a page target, attach.
                let url = format!("ws://127.0.0.1:{port}{ws_path}");
                let (ws, _) = connect(&url)
                    .map_err(|e| trf!("连接 CDP 失败:{e}", "failed to connect CDP: {e}"))?;
                (ws, Some(child))
            }
        };
        set_read_timeout(&ws, Duration::from_secs(30));

        let mut next_id = 1i64;
        // Create a real page target and attach with a flat session.
        let created = cdp_call(&mut ws, &mut next_id, None, "Target.createTarget", json!({"url":"about:blank"}))?;
        let target_id = created["targetId"].as_str().unwrap_or_default().to_string();
        let attached = cdp_call(
            &mut ws,
            &mut next_id,
            None,
            "Target.attachToTarget",
            json!({"targetId": target_id, "flatten": true}),
        )?;
        let session_id = attached["sessionId"].as_str().unwrap_or_default().to_string();
        if session_id.is_empty() {
            if let Some(mut c) = child {
                let _ = c.kill();
            }
            return Err(trf!("CDP 会话附加失败", "failed to attach CDP session").into());
        }

        let mut s = BrowserSession {
            child,
            ws,
            session_id: session_id.clone(),
            next_id,
            console: Vec::new(),
            surfaced: 0,
            pending_sessions: Vec::new(),
            last_click_blocker: None,
            current_url: String::new(),
            target_id: target_id.clone(),
            tab_order: vec![target_id.clone()],
            owner: String::new(),
            parked: HashMap::new(),
            foreign: Vec::new(),
            own_sessions: HashMap::from([(target_id, session_id.clone())]),
            session_parent: HashMap::new(),
            _profile: _guard,
        };
        s.prepare_page_session(&session_id);
        // Tabs already open are nobody's: the window's own first tab — closed
        // when we started the browser, a blank page nobody asked for — or what
        // an adopted browser's last run left. Counted as the first session's,
        // they took its tab numbers, and a close by number shut the wrong tab.
        let adopted_browser = s.child.is_none();
        if let Ok(r) = s.call(None, "Target.getTargets", json!({})) {
            for t in r["targetInfos"].as_array().into_iter().flatten() {
                let id = t["targetId"].as_str().unwrap_or_default().to_string();
                if t["type"].as_str() != Some("page") || id == s.target_id {
                    continue;
                }
                if !adopted_browser && t["url"].as_str() == Some("about:blank") {
                    let _ = s.call(None, "Target.closeTarget", json!({"targetId": id}));
                } else {
                    s.foreign.push(id);
                }
            }
        }
        // And at the browser level, for targets the page did not create.
        let _ = s.call(
            None,
            "Target.setAutoAttach",
            json!({"autoAttach": true, "waitForDebuggerOnStart": false, "flatten": true}),
        );
        s.enable_pending_sessions();
        Ok(s)
    }

    /// Enable what this module consumes on a tab's page session — at launch,
    /// and on a tab switched to for the first time.
    fn prepare_page_session(&mut self, sid: &str) {
        // Runtime.enable surfaces console API calls + uncaught exceptions;
        // Log.enable surfaces browser log entries.
        let _ = self.call(Some(sid), "Page.enable", json!({}));
        let _ = self.call(Some(sid), "Runtime.enable", json!({}));
        // New-headless parks rendering for unfocused pages — a later
        // captureScreenshot then waits on a frame that never comes and hits
        // the CDP read timeout (observed on Chrome 150 after a plain
        // scroll). Emulating focus keeps the compositor producing frames;
        // Puppeteer ships the same call for exactly this reason.
        let _ = self.call(Some(sid), "Emulation.setFocusEmulationEnabled", json!({"enabled": true}));
        let _ = self.call(Some(sid), "Log.enable", json!({}));
        // Everything the page spawns reports on its OWN session: a cross-origin
        // iframe, a window it opens, a worker. Without this they are simply not
        // attached, and their errors appear in Chrome's console — where the user
        // sees them — while `browser_console` comes back empty, which is exactly
        // the shape of "the browser shows an error the tool cannot find".
        let _ = self.call(
            Some(sid),
            "Target.setAutoAttach",
            json!({"autoAttach": true, "waitForDebuggerOnStart": false, "flatten": true}),
        );
    }

    /// Whether an event comes from the tab being driven: its own session, or
    /// one attached under it (an iframe, a worker, a window it opened). Another
    /// tab's navigation used to move `current_url` and clear the console as if
    /// it were this one's.
    fn belongs_to_this_tab(&self, v: &Value) -> bool {
        let Some(mut sid) = v.get("sessionId").and_then(|s| s.as_str()) else { return true };
        for _ in 0..16 {
            if sid == self.session_id {
                return true;
            }
            match self.session_parent.get(sid) {
                Some(Some(parent)) => sid = parent,
                _ => return false,
            }
        }
        false
    }

    /// Send a CDP method to the page session and pump events until its reply.
    fn call(&mut self, session: Option<&str>, method: &str, params: Value) -> Result<Value, String> {
        let id = self.next_id;
        self.next_id += 1;
        let mut msg = json!({"id": id, "method": method, "params": params});
        if let Some(sid) = session {
            msg["sessionId"] = json!(sid);
        }
        self.ws
            .send(Message::Text(msg.to_string().into()))
            .map_err(|e| trf!("CDP 发送失败:{e}", "CDP send failed: {e}"))?;
        self.pump_until(id)
    }

    /// Read frames until the response with `id` arrives, buffering events.
    fn pump_until(&mut self, id: i64) -> Result<Value, String> {
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            if Instant::now() > deadline {
                return Err(trf!("CDP 响应超时", "CDP response timed out").into());
            }
            let frame = match self.ws.read() {
                Ok(Message::Text(t)) => t.to_string(),
                Ok(Message::Binary(_)) | Ok(Message::Ping(_)) | Ok(Message::Pong(_)) => continue,
                Ok(Message::Close(_)) => return Err(trf!("CDP 连接已关闭", "the CDP connection closed")),
                Ok(Message::Frame(_)) => continue,
                Err(tungstenite::Error::Io(e)) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    return Err(trf!("CDP 读取超时", "CDP read timed out").into());
                }
                Err(e) => return Err(trf!("CDP 读取失败:{e}", "CDP read failed: {e}")),
            };
            let v: Value = match serde_json::from_str(&frame) {
                Ok(v) => v,
                Err(_) => continue,
            };
            if v.get("id").and_then(|x| x.as_i64()) == Some(id) {
                if let Some(err) = v.get("error") {
                    return Err(trf!("CDP 报错:{}", "CDP error: {}", err["message"].as_str().unwrap_or("unknown")));
                }
                return Ok(v.get("result").cloned().unwrap_or(Value::Null));
            }
            // Not our reply — record console-worthy events.
            self.record_event(&v);
        }
    }

    /// Collect console API calls, uncaught exceptions and log entries.
    fn record_event(&mut self, v: &Value) {
        let method = v.get("method").and_then(|m| m.as_str()).unwrap_or("");
        let p = v.get("params").cloned().unwrap_or(Value::Null);
        match method {
            "Page.frameNavigated" => {
                // Main frame only (no parentId): clicks and redirects move the
                // page without a navigate() call. And this tab's main frame:
                // a cross-origin iframe's document is the main frame of ITS
                // session, and so is another tab's.
                let frame = &p["frame"];
                let ours = v.get("sessionId").and_then(|s| s.as_str()) == Some(self.session_id.as_str());
                if ours && frame.get("parentId").and_then(|v| v.as_str()).is_none() {
                    if let Some(u) = frame["url"].as_str() {
                        self.current_url = u.to_string();
                    }
                    // A new document — a reload included — starts a new
                    // console, as Chrome's does unless "Preserve log" is on.
                    // Kept, the old page's errors outlived the fix: a coding
                    // session refreshed three times and read the same
                    // SyntaxError from browser_console each time, from a page
                    // that no longer threw it. In-page route changes
                    // (navigatedWithinDocument) are the same document and
                    // keep their console.
                    self.console.clear();
                    self.surfaced = 0;
                }
            }
            "Target.attachedToTarget" => {
                if let Some(sid) = p["sessionId"].as_str() {
                    self.pending_sessions.push(sid.to_string());
                    let parent = v.get("sessionId").and_then(|s| s.as_str()).map(str::to_string);
                    self.session_parent.insert(sid.to_string(), parent);
                }
            }
            "Target.detachedFromTarget" => {
                if let Some(sid) = p["sessionId"].as_str() {
                    self.session_parent.remove(sid);
                    self.own_sessions.retain(|_, own| own != sid);
                }
            }
            _ if !self.belongs_to_this_tab(v) && method != "Page.javascriptDialogOpening" => {}
            "Runtime.consoleAPICalled" => {
                let level = p["type"].as_str().unwrap_or("log");
                let args: Vec<String> = p["args"]
                    .as_array()
                    .map(|a| a.iter().map(remote_object_to_string).collect())
                    .unwrap_or_default();
                self.push_console(format!("[{level}] {}", args.join(" ")));
            }
            "Runtime.exceptionThrown" => {
                let d = &p["exceptionDetails"];
                let text = d["exception"]["description"]
                    .as_str()
                    .or_else(|| d["text"].as_str())
                    .unwrap_or("Uncaught exception");
                self.push_console(format!("[exception] {text}"));
            }
            // A native dialog FREEZES the page's JS engine — an in-flight
            // Runtime.evaluate never replies and every later call times out.
            // Handle it right here in the event pump: OK an alert (its only
            // button), DECLINE confirm/prompt/beforeunload (auto-accepting
            // could trigger destructive paths). Fire-and-forget: waiting for
            // the reply would recurse into pump_until and eat the pending
            // response; the stray ack is dropped by the id filter later.
            // The dialog text goes to the console so the model SEES why the
            // page paused (e.g. a form backend's alert on failure).
            "Page.javascriptDialogOpening" => {
                let dtype = p["type"].as_str().unwrap_or("alert");
                let text = p["message"].as_str().unwrap_or("");
                let accept = dtype == "alert";
                let id = self.next_id;
                self.next_id += 1;
                // Answered on the session it opened in — a dialog in another
                // tab freezes that tab, and is answered there.
                let on = v.get("sessionId").and_then(|s| s.as_str()).unwrap_or(&self.session_id).to_string();
                let cmd = json!({
                    "id": id,
                    "sessionId": on,
                    "method": "Page.handleJavaScriptDialog",
                    "params": { "accept": accept },
                });
                let _ = self.ws.send(Message::Text(cmd.to_string().into()));
                if !self.belongs_to_this_tab(v) {
                    return;
                }
                self.push_console(format!(
                    "[dialog] {dtype}: {text} ({})",
                    if accept {
                        "auto-accepted".to_string()
                    } else {
                        // Else a Delete button that asks first looks broken.
                        crate::agent::tr(
                            "auto-dismissed:浏览器自动点了「取消」,所以它问的这件事没有执行,这不是页面的错",
                            "auto-dismissed: the browser answered Cancel by itself, so what it asks about was not done; that is no fault of the page",
                        )
                    }
                ));
            }
            "Log.entryAdded" => {
                let e = &p["entry"];
                let level = e["level"].as_str().unwrap_or("info");
                // The browser asks for an icon of its own accord. That a page
                // has none is no fault in it, and it was gone looking for.
                let icon = e["url"].as_str().is_some_and(|u| u.split(['?', '#']).next().unwrap_or("").ends_with("/favicon.ico"));
                if matches!(level, "error" | "warning") && !icon {
                    self.push_console(format!("[{level}] {}", e["text"].as_str().unwrap_or("")));
                }
            }
            _ => {}
        }
    }

    /// Is this a page whose console the developer OWNS — a dev server or a
    /// local file — as opposed to someone else's website? Console auto-attach
    /// is gated on this: real sites routinely spew third-party errors
    /// (analytics, CSP, ad scripts) that would pollute every interaction.
    fn is_local_page_url(url: &str) -> bool {
        let u = url.trim().to_ascii_lowercase();
        if u.starts_with("file://") || u.starts_with("data:") || u.starts_with("about:") {
            return true;
        }
        let rest = match u.strip_prefix("http://").or_else(|| u.strip_prefix("https://")) {
            Some(r) => r,
            None => return false,
        };
        let host = rest.split(['/', '?', '#']).next().unwrap_or("");
        let host = host.strip_prefix('[').map(|h| h.split(']').next().unwrap_or(h)).unwrap_or_else(
            || host.split(':').next().unwrap_or(""),
        );
        host == "localhost"
            || host.ends_with(".localhost")
            || host == "127.0.0.1"
            || host == "0.0.0.0"
            || host == "::1"
    }

    /// Error-class console lines the model hasn't seen yet ([error] /
    /// [exception] / [dialog]) — auto-attached to interaction results so a
    /// broken page is impossible to miss. Advances the cursor; info/log lines
    /// stay buffered for an explicit browser_console call.
    fn unsurfaced_errors(&mut self) -> Vec<String> {
        self.pump_pending();
        let from = self.surfaced.min(self.console.len());
        let errs: Vec<String> = self.console[from..]
            .iter()
            .filter(|l| {
                l.starts_with("[error]") || l.starts_with("[exception]") || l.starts_with("[dialog]")
            })
            .cloned()
            .collect();
        self.surfaced = self.console.len();
        errs
    }

    /// Newest wins. The buffer used to stop at 200 lines and drop everything
    /// after — so on a chatty page the error from the action just taken never
    /// reached the model, until a browser_console read happened to trim it.
    fn push_console(&mut self, line: String) {
        self.console.push(line);
        if self.console.len() > CONSOLE_KEEP {
            let cut = self.console.len() - CONSOLE_KEEP;
            self.console.drain(..cut);
            self.surfaced = self.surfaced.saturating_sub(cut);
        }
    }

    /// The console as Chrome would show it. Reading does NOT empty it: a model
    /// debugging a page looks more than once, and a second look answering
    /// "console is empty" while the browser still shows the error is worse than
    /// repeating a line. The buffer is trimmed to a bound instead.
    fn drain_console(&mut self) -> String {
        // Also pump any pending frames (non-blocking-ish) so freshly-logged
        // messages are included even without an intervening command.
        self.pump_pending();
        self.enable_pending_sessions();
        // Enabling a session can produce a burst of buffered entries.
        self.pump_pending();
        if self.console.len() > CONSOLE_KEEP {
            let cut = self.console.len() - CONSOLE_KEEP;
            self.console.drain(..cut);
            self.surfaced = self.surfaced.saturating_sub(cut);
        }
        if self.console.is_empty() {
            return "（控制台无输出 / console is empty）".into();
        }
        // Everything has now been shown, so nothing here is "unsurfaced" any
        // more — a later interaction attaches only what arrives after this.
        self.surfaced = self.console.len();
        self.console.join("\n")
    }

    /// Drain frames already waiting on the socket (short read timeout).
    /// Turn on the domains we read for every session that attached while we
    /// were pumping. Called outside the pump loop, which cannot send.
    fn enable_pending_sessions(&mut self) {
        while let Some(sid) = self.pending_sessions.pop() {
            let _ = self.call(Some(&sid), "Runtime.enable", json!({}));
            let _ = self.call(Some(&sid), "Log.enable", json!({}));
            // A target this one spawns in turn reports the same way.
            let _ = self.call(
                Some(&sid),
                "Target.setAutoAttach",
                json!({"autoAttach": true, "waitForDebuggerOnStart": false, "flatten": true}),
            );
        }
    }

    fn pump_pending(&mut self) {
        // Drain what has already arrived; don't sit waiting for more. Anything
        // sent while this returns is still in the socket and the next drain
        // takes it — and every one of these is called in a loop. A blocking
        // window here is paid on EVERY call, and it is empty nearly every
        // time, which put more than a hundred milliseconds on each poll of
        // `wait_settled` and so on every click, type and scroll the agent made.
        set_read_timeout(&self.ws, Duration::from_millis(2));
        for _ in 0..500 {
            match self.ws.read() {
                Ok(Message::Text(t)) => {
                    if let Ok(v) = serde_json::from_str::<Value>(&t) {
                        self.record_event(&v);
                    }
                }
                _ => break,
            }
        }
        set_read_timeout(&self.ws, Duration::from_secs(30));
    }

    fn navigate(&mut self, url: &str) -> Result<String, String> {
        let sid = self.session_id.clone();
        let r = self.call(Some(&sid), "Page.navigate", json!({"url": url}))?;
        if let Some(err) = r.get("errorText").and_then(|e| e.as_str()) {
            if !err.is_empty() {
                return Err(trf!("导航失败:{err}", "navigation failed: {err}"));
            }
        }
        let (final_url, title, rich) = self.settle_and_digest()?;
        Ok(trf!(
            "已打开:{}\n标题:{}\n\n{}",
            "Loaded: {}\nTitle: {}\n\n{}",
            final_url,
            title,
            rich
        ))
    }

    /// True reload of the current page, cache ignored — the local-dev verb.
    /// The webapp walkthrough caught the 35B "refreshing" by re-screenshotting
    /// the STALE render after editing files; without a reload the page can't
    /// show the new code, no matter how it is observed.
    fn refresh(&mut self) -> Result<String, String> {
        let sid = self.session_id.clone();
        self.call(Some(&sid), "Page.reload", json!({"ignoreCache": true}))?;
        let (final_url, title, rich) = self.settle_and_digest()?;
        Ok(trf!(
            "已刷新(忽略缓存):{}\n标题:{}\n\n{}",
            "Reloaded (cache ignored): {}\nTitle: {}\n\n{}",
            final_url,
            title,
            rich
        ))
    }

    /// The browser's tabs, in the order this session first saw them: (target,
    /// title, url). Pages only — not workers, iframes or extensions.
    fn page_tabs(&mut self) -> Result<Vec<(String, String, String)>, String> {
        let r = self.call(None, "Target.getTargets", json!({}))?;
        let pages: Vec<(String, String, String)> = r["targetInfos"]
            .as_array()
            .map(|a| {
                a.iter()
                    .filter(|t| t["type"].as_str() == Some("page"))
                    .map(|t| {
                        let s = |k: &str| t[k].as_str().unwrap_or("").to_string();
                        (s("targetId"), s("title"), s("url"))
                    })
                    .collect()
            })
            .unwrap_or_default();
        let open = |id: &String| pages.iter().any(|(p, _, _)| p == id);
        self.tab_order.retain(open);
        self.foreign.retain(open);
        for (tabs, _) in self.parked.values_mut() {
            tabs.retain(open);
        }
        // A tab nobody owns yet — one a page or a click opened, one opened by
        // hand in the window — belongs to the session driving now.
        for (id, _, _) in &pages {
            let owned = self.tab_order.contains(id)
                || self.foreign.contains(id)
                || self.parked.values().any(|(t, _)| t.contains(id));
            if !owned {
                self.tab_order.push(id.clone());
            }
        }
        let mut ordered = Vec::with_capacity(pages.len());
        for id in &self.tab_order {
            if let Some(t) = pages.iter().find(|(p, _, _)| p == id) {
                ordered.push(t.clone());
            }
        }
        Ok(ordered)
    }

    /// Drive another tab from now on: attach to it (once), bring it to the
    /// front, and start its console afresh.
    fn switch_to_tab(&mut self, target: &str, url: &str) -> Result<(), String> {
        let sid = match self.own_sessions.get(target) {
            Some(sid) => sid.clone(),
            None => {
                let attached = self.call(None, "Target.attachToTarget", json!({"targetId": target, "flatten": true}))?;
                let sid = attached["sessionId"].as_str().unwrap_or_default().to_string();
                if sid.is_empty() {
                    return Err(trf!("无法附加到该标签页", "could not attach to that tab"));
                }
                self.prepare_page_session(&sid);
                self.own_sessions.insert(target.to_string(), sid.clone());
                sid
            }
        };
        let _ = self.call(None, "Target.activateTarget", json!({"targetId": target}));
        self.session_id = sid;
        self.target_id = target.to_string();
        self.current_url = url.to_string();
        self.console.clear();
        self.surfaced = 0;
        self.last_click_blocker = None;
        self.enable_pending_sessions();
        Ok(())
    }

    /// Drive `owner`'s tabs from now on: the tab it was on, or its last one,
    /// or — the first time a session browses — a blank tab of its own.
    fn activate_owner(&mut self, owner: &str) -> Result<(), String> {
        if owner == self.owner {
            return Ok(());
        }
        // The tab the browser opened with belongs to nobody until someone
        // browses: it becomes the first session's, rather than a blank left
        // behind.
        if self.owner.is_empty() && !self.parked.contains_key(owner) {
            self.owner = owner.to_string();
            return Ok(());
        }
        let mine = std::mem::take(&mut self.tab_order);
        let was = std::mem::replace(&mut self.owner, owner.to_string());
        self.parked.insert(was, (mine, self.target_id.clone()));
        let (tabs, on) = self.parked.remove(owner).unwrap_or_default();
        self.tab_order = tabs;
        let open = self.page_tabs()?;
        match open.iter().find(|(id, _, _)| *id == on).or(open.last()).cloned() {
            Some((id, _, url)) => self.switch_to_tab(&id, &url),
            None => {
                let created = self.call(None, "Target.createTarget", json!({"url": "about:blank"}))?;
                let id = created["targetId"].as_str().unwrap_or_default().to_string();
                self.tab_order.push(id.clone());
                self.switch_to_tab(&id, "about:blank")
            }
        }
    }

    /// Close `owner`'s tabs. False when no other session has a tab open — then
    /// the browser itself is what closes (the caller's job).
    fn close_owner(&mut self, owner: &str) -> Result<bool, String> {
        let _ = self.page_tabs();
        let others = self
            .parked
            .iter()
            .filter(|(o, _)| o.as_str() != owner)
            .any(|(_, (t, _))| !t.is_empty())
            || (owner != self.owner && !self.tab_order.is_empty());
        if !others {
            return Ok(false);
        }
        let tabs = if owner == self.owner {
            std::mem::take(&mut self.tab_order)
        } else {
            self.parked.remove(owner).map(|(t, _)| t).unwrap_or_default()
        };
        for id in &tabs {
            let _ = self.call(None, "Target.closeTarget", json!({"targetId": id}));
            if let Some(sid) = self.own_sessions.remove(id) {
                self.session_parent.remove(&sid);
            }
        }
        // The driven tab is gone: drive one that is still open, another
        // session's, until a command comes from this session again.
        if owner == self.owner {
            let next = self.parked.iter().find(|(_, (t, _))| !t.is_empty()).map(|(o, _)| o.clone());
            if let Some(next) = next {
                let (tabs, on) = self.parked.remove(&next).unwrap_or_default();
                self.owner = next;
                self.tab_order = tabs;
                let open = self.page_tabs()?;
                if let Some((id, _, url)) = open.iter().find(|(id, _, _)| *id == on).or(open.last()).cloned() {
                    self.switch_to_tab(&id, &url)?;
                }
            }
        }
        Ok(true)
    }

    /// The tab list as the model reads it: numbered, the driven one marked.
    fn tab_list_text(&self, tabs: &[(String, String, String)]) -> String {
        let mut out = String::new();
        for (i, (id, title, url)) in tabs.iter().enumerate() {
            let mark = if *id == self.target_id { trf!(" (当前)", " (current)") } else { String::new() };
            let title = if title.trim().is_empty() { "-".to_string() } else { title.trim().chars().take(80).collect() };
            out.push_str(&format!("{}. {title}{mark}\n   {url}\n", i + 1));
        }
        out
    }

    /// `browser_tabs`: list (default), new [url], select <n>, close [n].
    fn tabs(&mut self, action: &str, index: Option<usize>, url: Option<&str>) -> Result<String, String> {
        let tabs = self.page_tabs()?;
        let pick = |n: Option<usize>| -> Result<(String, String, String), String> {
            let n = n.ok_or_else(|| trf!("需要 index(标签页编号,见 browser_tabs 列表)", "need index (the tab's number from the browser_tabs list)"))?;
            tabs.get(n.wrapping_sub(1)).cloned().ok_or_else(|| {
                trf!("没有第 {n} 个标签页(共 {} 个)", "there is no tab {n} ({} open)", tabs.len())
            })
        };
        match action {
            "new" | "open" => {
                let created = self.call(None, "Target.createTarget", json!({"url": "about:blank"}))?;
                let id = created["targetId"].as_str().unwrap_or_default().to_string();
                self.page_tabs()?;
                self.switch_to_tab(&id, "about:blank")?;
                let n = self.tab_order.iter().position(|t| *t == id).map_or(0, |i| i + 1);
                match url.map(str::trim).filter(|u| !u.is_empty()) {
                    Some(u) => {
                        let loaded = self.navigate(u)?;
                        Ok(trf!("已在新标签页 {n} 打开。\n\n{}", "Opened in new tab {n}.\n\n{}", loaded))
                    }
                    None => Ok(trf!("已新建标签页 {n} 并切换过去(空白页)。", "Opened new tab {n} (blank) and switched to it.")),
                }
            }
            "select" | "switch" | "activate" => {
                let (id, _, url) = pick(index)?;
                self.switch_to_tab(&id, &url)?;
                let n = index.unwrap_or(0);
                let (final_url, title, rich) = self.settle_and_digest()?;
                Ok(trf!(
                    "已切换到标签页 {n}:{}\n标题:{}\n\n{}",
                    "Switched to tab {n}: {}\nTitle: {}\n\n{}",
                    final_url,
                    title,
                    rich
                ))
            }
            "close" => {
                let (id, _, _) = match index {
                    Some(_) => pick(index)?,
                    None => tabs.iter().find(|(t, _, _)| *t == self.target_id).cloned().ok_or_else(|| trf!("没有可关闭的标签页", "no tab to close"))?,
                };
                self.call(None, "Target.closeTarget", json!({"targetId": id}))?;
                if let Some(sid) = self.own_sessions.remove(&id) {
                    self.session_parent.remove(&sid);
                }
                // closeTarget answers before the tab is gone from the list.
                for _ in 0..20 {
                    if !self.page_tabs()?.iter().any(|(t, _, _)| *t == id) {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(50));
                }
                // Closing the tab being driven moves to the one before it in
                // the list — or to a fresh blank tab, so there is always a page.
                let left = self.page_tabs()?;
                if id == self.target_id {
                    let was = tabs.iter().position(|(t, _, _)| *t == id).unwrap_or(0);
                    match left.get(was.saturating_sub(1)).or(left.first()).cloned() {
                        Some((next, _, url)) => self.switch_to_tab(&next, &url)?,
                        None => {
                            let created = self.call(None, "Target.createTarget", json!({"url": "about:blank"}))?;
                            let next = created["targetId"].as_str().unwrap_or_default().to_string();
                            self.switch_to_tab(&next, "about:blank")?;
                        }
                    }
                }
                let left = self.page_tabs()?;
                Ok(trf!("已关闭。现在的标签页:\n{}", "Closed. Tabs now:\n{}", self.tab_list_text(&left)))
            }
            _ => Ok(trf!(
                "{} 个标签页:\n{}\n切换:browser_tabs {{\"action\":\"select\",\"index\":n}};新开:{{\"action\":\"new\",\"url\":\"…\"}};关闭:{{\"action\":\"close\",\"index\":n}}。",
                "{} tab(s):\n{}\nSwitch: browser_tabs {{\"action\":\"select\",\"index\":n}}; open: {{\"action\":\"new\",\"url\":\"…\"}}; close: {{\"action\":\"close\",\"index\":n}}.",
                tabs.len(),
                self.tab_list_text(&tabs)
            )),
        }
    }

    /// After a click: a tab it opened (a `target=_blank` link, `window.open`)
    /// is where the user would now be looking — Chrome brings it to the front
    /// — so the agent follows it, and says so. Before, the agent went on
    /// reading the tab it clicked in and never saw the page it had opened.
    fn follow_new_tab(&mut self, before: &[String], result: String) -> Result<String, String> {
        // A tab opened by a click can take a moment to appear.
        let mut fresh = None;
        for _ in 0..6 {
            let tabs = self.page_tabs()?;
            if let Some(t) = tabs.into_iter().rev().find(|(id, _, _)| !before.contains(id)) {
                fresh = Some(t);
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let Some((id, _, url)) = fresh else { return Ok(result) };
        let back = self.tab_order.iter().position(|t| *t == self.target_id).map_or(1, |i| i + 1);
        self.switch_to_tab(&id, &url)?;
        let n = self.tab_order.iter().position(|t| *t == id).map_or(0, |i| i + 1);
        let (final_url, title, rich) = self.settle_and_digest()?;
        Ok(trf!(
            "{}\n\n[新标签页] 这次点击打开了标签页 {n},已切换过去(回原页:browser_tabs {{\"action\":\"select\",\"index\":{back}}}):{}\n标题:{}\n\n{}",
            "{}\n\n[new tab] The click opened tab {n}; switched to it (back: browser_tabs {{\"action\":\"select\",\"index\":{back}}}): {}\nTitle: {}\n\n{}",
            result,
            final_url,
            title,
            rich
        ))
    }

    /// `browser_eval`: the agent's JavaScript, run the way DevTools' console
    /// runs it — top-level `await`, `const` declared again on the next call,
    /// the last expression's value as the result — and a body that `return`s
    /// runs as an async function. A promise is waited for, but not past
    /// `EVAL_AWAIT_MS`; a script that never stops is cut at `EVAL_RUN_MS`.
    /// Before, a statement body ran in a plain function (`await` was a syntax
    /// error, `const x = …; x` came back undefined), and a promise that never
    /// settled held the call for 30 s, read as a dead browser and relaunched
    /// it — the page gone, the code run again on a blank one.
    fn eval_user(&mut self, code: &str) -> Result<String, String> {
        let r = self.evaluate_in_page(code, true);
        let r = match r {
            Ok(v) if exception_text(&v).is_some_and(|t| t.contains("Illegal return statement")) => {
                self.evaluate_in_page(&format!("(async () => {{\n{code}\n}})()"), false)
            }
            other => other,
        };
        let out = self.eval_result(r);
        let sid = self.session_id.clone();
        let _ = self.call(Some(&sid), "Runtime.releaseObjectGroup", json!({"objectGroup": EVAL_GROUP}));
        out.map(cap_eval)
    }

    fn evaluate_in_page(&mut self, expression: &str, repl: bool) -> Result<Value, String> {
        let sid = self.session_id.clone();
        // In REPL mode the reply waits for the script's top-level `await`s —
        // `awaitPromise` or not — so the wait is bounded here, not by the
        // 30 s that would read as a dead browser.
        let reply = self.call_within(
            &sid,
            "Runtime.evaluate",
            json!({
                "expression": expression,
                "replMode": repl,
                "awaitPromise": false,
                "returnByValue": false,
                "userGesture": true,
                "objectGroup": EVAL_GROUP,
                "timeout": EVAL_RUN_MS,
            }),
            Duration::from_millis(EVAL_AWAIT_MS),
        )?;
        reply.ok_or_else(|| {
            trf!(
                "代码在 {} 秒内没有结束,已不再等待(它可能仍在页面里运行)。",
                "The code did not finish within {} s; stopped waiting (it may still be running in the page).",
                EVAL_AWAIT_MS / 1000
            )
        })
    }

    /// `call`, waiting at most `limit` for the reply: `None` when it has not
    /// come by then. Its reply arriving later is dropped like any reply
    /// nobody is waiting for.
    fn call_within(&mut self, session: &str, method: &str, params: Value, limit: Duration) -> Result<Option<Value>, String> {
        let id = self.next_id;
        self.next_id += 1;
        let msg = json!({"id": id, "method": method, "params": params, "sessionId": session});
        self.ws
            .send(Message::Text(msg.to_string().into()))
            .map_err(|e| trf!("CDP 发送失败:{e}", "CDP send failed: {e}"))?;
        let deadline = Instant::now() + limit;
        set_read_timeout(&self.ws, Duration::from_millis(200));
        let out = loop {
            if Instant::now() > deadline {
                break Ok(None);
            }
            let frame = match self.ws.read() {
                Ok(Message::Text(t)) => t.to_string(),
                Ok(Message::Close(_)) => break Err(trf!("CDP 连接已关闭", "the CDP connection closed")),
                Ok(_) => continue,
                Err(tungstenite::Error::Io(e))
                    if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) =>
                {
                    continue
                }
                Err(e) => break Err(trf!("CDP 读取失败:{e}", "CDP read failed: {e}")),
            };
            let Ok(v) = serde_json::from_str::<Value>(&frame) else { continue };
            if v.get("id").and_then(|x| x.as_i64()) == Some(id) {
                if let Some(err) = v.get("error") {
                    break Err(trf!("CDP 报错:{}", "CDP error: {}", err["message"].as_str().unwrap_or("unknown")));
                }
                break Ok(Some(v.get("result").cloned().unwrap_or(Value::Null)));
            }
            self.record_event(&v);
        };
        set_read_timeout(&self.ws, Duration::from_secs(30));
        out
    }

    fn eval_result(&mut self, r: Result<Value, String>) -> Result<String, String> {
        let r = r?;
        if let Some(text) = exception_text(&r) {
            return Err(trf!("JS 报错:{text}", "JS error: {text}"));
        }
        let mut result = r["result"].clone();
        if result["subtype"].as_str() == Some("promise") {
            let sid = self.session_id.clone();
            let settled = self.call(
                Some(&sid),
                "Runtime.callFunctionOn",
                json!({
                    "objectId": result["objectId"],
                    "functionDeclaration": EVAL_SETTLE_JS,
                    "arguments": [{"value": EVAL_AWAIT_MS}],
                    "awaitPromise": true,
                    "returnByValue": false,
                    "objectGroup": EVAL_GROUP,
                }),
            )?;
            if let Some(text) = exception_text(&settled) {
                return Err(trf!("JS 报错:{text}", "JS error: {text}"));
            }
            result = settled["result"].clone();
            if result["value"].as_str() == Some(EVAL_TIMEOUT_MARK) {
                return Err(trf!(
                    "Promise 在 {} 秒内没有结束,已不再等待(页面里的操作可能仍在进行)。",
                    "The promise did not settle within {} s; stopped waiting (whatever it started may still be running in the page).",
                    EVAL_AWAIT_MS / 1000
                ));
            }
        }
        // An object or a function is shown by the page itself (EVAL_SHOW_JS);
        // a primitive comes back as its value.
        if let Some(id) = result["objectId"].as_str().map(str::to_string) {
            let sid = self.session_id.clone();
            if let Ok(shown) = self.call(
                Some(&sid),
                "Runtime.callFunctionOn",
                json!({"objectId": id, "functionDeclaration": EVAL_SHOW_JS, "returnByValue": true}),
            ) {
                if exception_text(&shown).is_none() {
                    return Ok(remote_object_to_string(&shown["result"]));
                }
            }
        }
        Ok(remote_object_to_string(&result))
    }

    /// Shared post-load tail: settle, re-arm the async watcher, read back
    /// url/title, and build the text digest.
    fn settle_and_digest(&mut self) -> Result<(String, String, String), String> {
        // Give the page a moment to load + settle (SPA JS, first paint), then
        // arm the async-work watcher for the interactions that follow.
        std::thread::sleep(Duration::from_millis(1200));
        self.pump_pending();
        self.install_settle();
        let title = self.eval("document.title").unwrap_or_default().trim_matches('"').to_string();
        let final_url = self.eval("location.href").unwrap_or_default().trim_matches('"').to_string();
        self.current_url = final_url.clone();
        let rich = self.rich_digest(4000)?;
        Ok((final_url, title, rich))
    }

    /// Install the async-work watcher (idempotent, best-effort).
    fn install_settle(&mut self) {
        let _ = self.eval(SETTLE_INSTALL_JS);
    }

    /// Wait for the page to finish reacting to the action we just performed,
    /// in two phases:
    ///   1. up to `work_ms`, wait for work to START — an in-flight fetch/XHR or
    ///      a DOM change past the baseline. A submit whose confirmation arrives
    ///      a second later (network round-trip, or a plain `setTimeout` render
    ///      with no request at all) is caught here; a genuinely dead click pays
    ///      this wait once and reports "nothing happened".
    ///   2. then wait for quiet — no requests in flight and no change for
    ///      `quiet_ms` — capped by `max_ms` overall.
    /// Returns whether any work was observed.
    /// Wait for the page to finish reacting — without waiting on a page that
    /// is merely alive.
    ///
    /// The rule used to be "no DOM mutation for `quiet_ms`", but the observer
    /// watches `class` and `style` across the whole document, so any site with
    /// an animation or a polling timer never goes quiet and every action spent
    /// the entire budget. Measured against a lesson page: clicking a control
    /// that changed nothing took 6.5 seconds, and a plain choice 1.5.
    ///
    /// Requests in flight are the signal that survives an animated page, so
    /// they decide how long to wait. Mutations only answer "did anything
    /// happen at all", which is worth a brief look when nothing went out on
    /// the wire. Returning early on a page that is still working is not the
    /// hazard it sounds like: the caller re-reads the page, and the repeat
    /// gate above tolerates a single unchanged result for exactly this reason.
    fn wait_settled(&mut self, max_ms: u64, _quiet_ms: u64) -> bool {
        // Each poll costs an eval round trip of its own — on the order of a
        // hundred milliseconds — so a budget counted in accumulated SLEEP runs
        // about three times longer in real time than it reads. Budgets here
        // are wall clock, and the sleep is short because the round trip
        // already paces the loop.
        const POLL: u64 = 40;
        /// Nothing on the wire: how long to keep looking before calling it done.
        const IDLE_LOOK: u64 = 700;
        /// After the last response, time for the render it causes.
        const RENDER_GRACE: u64 = 180;
        /// Quiet means nothing pending AND no new mutations. Once the page has
        /// been quiet this long it is done, and waiting out the rest of the
        /// look window is pure latency on every click the agent makes.
        const QUIET_EXIT: u64 = 130;
        /// ...but look at least this long first, or a click whose effect starts
        /// on the next frame reads as "already finished".
        const MIN_LOOK: u64 = 200;
        fn parse(s: &str) -> Option<(u32, u64, u64)> {
            let mut it = s.split(':');
            Some((
                it.next()?.parse().ok()?,
                it.next()?.parse().ok()?,
                it.next()?.parse().ok()?,
            ))
        }
        let raw = self.eval(SETTLE_POLL_JS).unwrap_or_default();
        let base = raw.trim_matches('"').to_string();
        if base == "none" {
            self.install_settle();
            return true;
        }
        let base_n = parse(&base).map(|(_, _, n)| n).unwrap_or(0);
        let started_at = std::time::Instant::now();
        let mut saw_net = false;
        let mut changed = false;
        let mut last_n = base_n;
        let mut quiet_since: Option<std::time::Instant> = None;
        while (started_at.elapsed().as_millis() as u64) < max_ms {
            std::thread::sleep(Duration::from_millis(POLL));
            self.pump_pending();
            let raw = self.eval(SETTLE_POLL_JS).unwrap_or_default();
            let s = raw.trim_matches('"');
            if s == "none" {
                self.install_settle();
                return true;
            }
            let Some((pending, _since, n)) = parse(s) else { break };
            if pending > 0 {
                saw_net = true;
            }
            if n > base_n {
                changed = true;
            }
            if saw_net && pending == 0 {
                std::thread::sleep(Duration::from_millis(RENDER_GRACE));
                return true;
            }
            // Nothing on the wire. Leave as soon as the DOM stops moving —
            // most clicks are local (a selection, a class, a panel) and finish
            // in a frame or two, and sitting out the whole look window put the
            // better part of a second on every one of them. Mutations only
            // hold the door open, never extend it: a page with a carousel or a
            // clock never goes quiet, so the look window still ends it.
            if !saw_net {
                if n == last_n {
                    let q = *quiet_since.get_or_insert_with(std::time::Instant::now);
                    let elapsed = started_at.elapsed().as_millis() as u64;
                    if elapsed >= MIN_LOOK && (q.elapsed().as_millis() as u64) >= QUIET_EXIT {
                        break;
                    }
                } else {
                    quiet_since = None;
                }
                if (started_at.elapsed().as_millis() as u64) >= IDLE_LOOK {
                    break;
                }
            }
            last_n = n;
        }
        changed
    }

    /// A compact digest of the page's interactive elements (used after navigate
    /// and by the `browser_read` tool). Keeps the model grounded in what's
    /// actually there, so it clicks by real visible text instead of guessing
    /// selectors.
    fn digest(&mut self) -> Result<String, String> {
        self.eval(&digest_js())
    }

    /// The elements a CSS selector matches — how many, and each one's own text
    /// and markup — for checking one element instead of reading the page.
    /// browser_read used to drop the selector and return the whole page, so a
    /// model checking `.card-note` got the same page text round after round
    /// and never learned whether the element was there.
    fn read_selector(&mut self, sel: &str) -> Result<String, String> {
        const SHOWN: usize = 20;
        let js = format!(
            r#"(function(){{
                var list;
                try{{ list=document.querySelectorAll({sel}); }}
                catch(e){{ return JSON.stringify({{bad:String((e&&e.message)||e)}}); }}
                var items=[];
                for(var i=0;i<list.length&&i<{shown};i++){{
                    var el=list[i], r=el.getBoundingClientRect(), cs=getComputedStyle(el);
                    var text=(el.innerText||el.textContent||'').trim();
                    var html=el.outerHTML||'';
                    items.push({{
                        visible:r.width>0&&r.height>0&&cs.visibility!=='hidden'&&cs.display!=='none',
                        text:text.length>600?text.slice(0,600)+'…':text,
                        html:html.length>500?html.slice(0,500)+'…':html
                    }});
                }}
                return JSON.stringify({{n:list.length,items:items}});
            }})()"#,
            sel = json!(sel),
            shown = SHOWN,
        );
        let raw = self.eval(&js)?;
        let v: serde_json::Value = serde_json::from_str(&raw)
            .map_err(|e| trf!("读取选择器结果失败: {e}", "could not read the selector result: {e}"))?;
        if let Some(bad) = v.get("bad").and_then(|b| b.as_str()) {
            return Err(trf!("`{}` 不是有效的 CSS 选择器: {}", "`{}` is not a valid CSS selector: {}", sel, bad));
        }
        let n = v.get("n").and_then(|n| n.as_u64()).unwrap_or(0) as usize;
        if n == 0 {
            return Ok(trf!(
                "选择器 `{}` 在当前页面没有匹配到任何元素。不带 selector 调用 browser_read 可读整页文字和元素清单。",
                "The selector `{}` matches no element on the current page. Call browser_read without a selector for the whole page's text and element list.",
                sel
            ));
        }
        let items = v.get("items").and_then(|i| i.as_array()).cloned().unwrap_or_default();
        let more = if n > items.len() {
            trf!("(下面是前 {} 个)", " (the first {} below)", items.len())
        } else {
            String::new()
        };
        let mut out = trf!("选择器 `{}` 匹配到 {} 个元素{}:", "The selector `{}` matches {} element(s){}:", sel, n, more);
        for (k, it) in items.iter().enumerate() {
            let field = |key: &str| it.get(key).and_then(|x| x.as_str()).unwrap_or("").to_string();
            let visible = it.get("visible").and_then(|x| x.as_bool()).unwrap_or(false);
            let text = field("text");
            out.push_str(&trf!(
                "\n\n#{} {}\n文字: {}\nHTML: {}",
                "\n\n#{} {}\ntext: {}\nHTML: {}",
                k + 1,
                if visible { trf!("(可见)", "(visible)") } else { trf!("(不可见)", "(hidden)") },
                if text.is_empty() { trf!("(空)", "(empty)") } else { text },
                field("html")
            ));
        }
        Ok(out)
    }

    /// The text substitute for a screenshot: the page's VISIBLE TEXT plus the
    /// interactive-element list (with current input values). Lets the model
    /// read everything that just appeared — dynamic rules, messages, results —
    /// as text, so it doesn't have to screenshot to "see" the page.
    fn rich_digest(&mut self, text_cap: usize) -> Result<String, String> {
        // All three parts in ONE evaluation. Every `eval` is a round trip to
        // the browser — on the order of a hundred milliseconds — and this
        // digest is what every page tool returns, so gathering it in three
        // calls made each click, type and scroll pay three of them. The parts
        // are joined with a control-character sentinel rather than JSON so the
        // page text passes through byte for byte (a region that legitimately
        // starts with a quote keeps it), and each part is guarded on its own so
        // one of them failing still leaves the others, as separate calls did.
        //
        // The page text is capped from the top. On a long page that hides
        // whatever appeared next to the control the agent just used, so the
        // third part adds the enclosing region's text — that is where
        // confirmations and inline errors live. Only when the cap actually bit;
        // the region script itself returns nothing until an interaction has
        // set the anchor.
        let js = format!(
            "(function(){{var g=function(f){{try{{return f()||'';}}catch(e){{return '';}}}};\
             var t=g(function(){{return {text};}});\
             var e=g(function(){{return {els};}});\
             var n=t.length>{cap}?g(function(){{return {near};}}):'';\
             return [t,e,n].join('{SEP_JS}');}})()",
            text = page_text_js(text_cap),
            els = digest_js(),
            cap = text_cap,
            near = NEAR_TEXT_JS.replace("__NEARCAP__", "1400"),
        );
        let raw = self.eval(&js).unwrap_or_default();
        let mut parts = raw.split(DIGEST_SEP);
        let text = parts.next().unwrap_or_default();
        let els = parts.next().unwrap_or_default();
        let region = parts.next().unwrap_or_default().trim();
        let mut near = String::new();
        if region.len() > 1 {
            near = trf!(
                "\n\n刚操作的元素所在区域(长页面已截断,这里是重点):\n{}",
                "\n\nThe region around the element you just used (the page text above was truncated — this is the part that matters):\n{}",
                region
            );
        }
        Ok(trf!(
            "页面可见文字(替代截图,直接读这个):\n{}{}\n\n可交互元素(按可见文字点击/向这些输入):\n{}",
            "Visible text (read this instead of screenshotting):\n{}{}\n\nInteractive elements (click by text / type into these):\n{}",
            text,
            near,
            els
        ))
    }

    /// Fields whose native validation is blocking the form the agent just used
    /// (empty `required`, malformed `type=email`, …) — invisible to page text.
    fn form_blockers(&mut self) -> Option<String> {
        let t = self.eval(FORM_BLOCKERS_JS).unwrap_or_default();
        (!t.trim().is_empty()).then(|| t.trim().to_string())
    }

    /// Full-page screenshot. First auto-scrolls through the page (triggering
    /// lazy-loaded images/sections), then returns to the top and captures the
    /// whole document — so nothing below the fold is missed or blank.
    fn screenshot(&mut self) -> Result<Vec<u8>, String> {
        // Order matters: freeze first, so reveals triggered by the scroll
        // land at their end state instantly instead of racing the capture.
        let _ = self.eval(FREEZE_ANIMATIONS_JS);
        let _ = self.eval(AUTOSCROLL_JS); // best-effort; ignore if it errors
        // The scroll pulls in lazy images and staged inserts; wait for those to
        // finish rather than for a fixed guess. CSS is already frozen, so this
        // only has to cover fetches and setTimeout chains.
        self.wait_settled(1500, 250);
        // "Full page" has to stop somewhere. An endless-scroll feed or a game
        // map is tens of thousands of pixels tall: decoding one costs hundreds
        // of megabytes before a single tile exists, and it splits into dozens
        // of pictures no model can be shown — a screenshot of a page like that
        // took the whole app down rather than answering. Capture a bounded
        // window from wherever the page is now, which is the part being worked
        // on; the rest is reachable by scrolling and capturing again.
        let m = self
            .eval("[Math.round(scrollY),innerWidth,Math.round(document.documentElement.scrollHeight)].join(',')")
            .unwrap_or_default();
        let n: Vec<f64> = m
            .trim_matches('"')
            .split(',')
            .filter_map(|v| v.trim().parse().ok())
            .collect();
        if let [top, width, doc_h] = n[..] {
            // Tiling cuts at width*0.72; six of those is already more than any
            // model is shown in one prompt.
            let cap = (width * 0.72 * 6.0).max(2000.0);
            if doc_h > cap && width > 0.0 {
                let y = top.min((doc_h - cap).max(0.0));
                return self.capture_clip(0.0, y, width, cap);
            }
        }
        self.capture(true)
    }

    /// Capture one rectangle of the page (page coordinates, CSS pixels).
    fn capture_clip(&mut self, x: f64, y: f64, w: f64, h: f64) -> Result<Vec<u8>, String> {
        let sid = self.session_id.clone();
        let r = self.call(
            Some(&sid),
            "Page.captureScreenshot",
            json!({
                "format": "png",
                "captureBeyondViewport": true,
                "clip": {"x": x, "y": y, "width": w, "height": h, "scale": 1},
            }),
        )?;
        let b64 = r["data"].as_str().ok_or(trf!("截图无数据", "no screenshot data"))?;
        use base64::Engine as _;
        base64::engine::general_purpose::STANDARD
            .decode(b64)
            .map_err(|e| trf!("截图解码失败:{e}", "screenshot decode failed: {e}"))
    }

    /// Snapshot of just the current viewport (no scrolling) — pairs with
    /// `scroll` for lazy-loaded pages the model wants to walk section by section.
    fn snapshot(&mut self) -> Result<Vec<u8>, String> {
        self.capture(false)
    }

    fn capture(&mut self, beyond_viewport: bool) -> Result<Vec<u8>, String> {
        let sid = self.session_id.clone();
        let r = self.call(
            Some(&sid),
            "Page.captureScreenshot",
            json!({"format": "png", "captureBeyondViewport": beyond_viewport}),
        )?;
        let b64 = r["data"].as_str().ok_or(trf!("截图无数据", "no screenshot data"))?;
        use base64::Engine as _;
        base64::engine::general_purpose::STANDARD
            .decode(b64)
            .map_err(|e| trf!("截图解码失败:{e}", "screenshot decode failed: {e}"))
    }

    /// Scroll the page: to "bottom"/"top", or by `by` pixels (default one
    /// viewport). Triggers lazy loading; returns the new scroll position.
    fn scroll(&mut self, to: Option<&str>, by: Option<f64>) -> Result<String, String> {
        let js = match to {
            Some("bottom") => "window.scrollTo(0, document.body.scrollHeight)".to_string(),
            Some("top") => "window.scrollTo(0, 0)".to_string(),
            _ => format!("window.scrollBy(0, {})", by.unwrap_or(0.0).max(1.0).max(0.0)),
        };
        // `by` defaults to one viewport when neither bottom/top nor an explicit
        // amount is given.
        let js = if to.is_none() && by.is_none() {
            "window.scrollBy(0, window.innerHeight*0.9)".to_string()
        } else {
            js
        };
        // Also dispatch a scroll event — some lazy-load listeners don't fire on
        // programmatic scrollTo in headless Chrome.
        self.eval(&format!("{js};window.dispatchEvent(new Event('scroll'))"))?;
        // Lazy-loaded sections arrive over the wire, so wait for the wire
        // rather than for a fixed guess: a slow one gets the time it needs and
        // a page with nothing to load costs a couple of polls.
        self.wait_settled(1500, 250);
        let pos = self
            .eval("Math.round(window.scrollY)+' / '+Math.round(document.body.scrollHeight)")
            .unwrap_or_default();
        // Surface any newly-revealed text/elements (lazy-load) so the model
        // reads what appeared without a screenshot.
        let rich = self.rich_digest(3500).unwrap_or_default();
        Ok(trf!(
            "已滚动,位置 scrollY: {}\n\n{}",
            "Scrolled, scrollY: {}\n\n{}",
            pos.trim_matches('"'),
            rich
        ))
    }

    fn eval(&mut self, expr: &str) -> Result<String, String> {
        self.evaluate(expr, false)
    }

    /// Whether what was just clicked can do anything at all: a listener on it
    /// or on something around it, or an element that acts by itself. A 4B
    /// wrote a page whose Add button nothing was bound to, clicked it, saw the
    /// page as it was, put that down to the browser and told the user that
    /// adding works. That nothing is bound is a fact the browser knows.
    fn clicked_is_wired(&mut self) -> bool {
        const JS: &str = r#"(function(){
            var e=window.__chatyLast;
            if(!e||!e.isConnected||typeof getEventListeners!=='function')return 'ok';
            var own="a[href],area[href],input,select,textarea,label,summary,option,video,audio,iframe,object,embed,[contenteditable=''],[contenteditable=true],[popovertarget],[commandfor]";
            var kinds=['click','dblclick','mousedown','mouseup','pointerdown','pointerup','touchstart','touchend','mouseover','mouseenter','pointerover','pointerenter','focus','focusin'];
            function heard(n){var l=getEventListeners(n)||{};return kinds.some(function(k){return l[k]&&l[k].length;});}
            for(var p=e;p;p=p.parentNode||p.host){
                if(p.nodeType===1&&(p.matches(own)||(p.tagName==='BUTTON'&&p.form&&p.type!=='button')))return 'ok';
                if(heard(p))return 'ok';
            }
            return heard(window)?'ok':'dead';
        })()"#;
        self.evaluate(JS, true).map(|r| r.trim_matches('"') != "dead").unwrap_or(true)
    }

    /// `eval`, with the console's own helpers (`getEventListeners`) in reach
    /// where they are asked for.
    fn evaluate(&mut self, expr: &str, console_helpers: bool) -> Result<String, String> {
        let sid = self.session_id.clone();
        let r = self.call(
            Some(&sid),
            "Runtime.evaluate",
            json!({"expression": expr, "returnByValue": true, "awaitPromise": true, "includeCommandLineAPI": console_helpers}),
        )?;
        if let Some(exc) = r.get("exceptionDetails") {
            let text = exc["exception"]["description"]
                .as_str()
                .or_else(|| exc["text"].as_str())
                .unwrap_or("evaluation error");
            return Err(trf!("JS 报错:{text}", "JS error: {text}"));
        }
        Ok(remote_object_to_string(&r["result"]))
    }

    /// Dispatch a REAL mouse click at viewport coordinates over CDP — the same
    /// event stream a human produces (move → press → release), so components
    /// that listen for mousedown/pointer events (React/Vue widgets, custom
    /// dropdowns) respond where a synthetic `el.click()` silently did nothing.
    fn mouse_click(&mut self, x: f64, y: f64) -> Result<(), String> {
        let sid = self.session_id.clone();
        self.call(
            Some(&sid),
            "Input.dispatchMouseEvent",
            json!({"type": "mouseMoved", "x": x, "y": y, "button": "none"}),
        )?;
        self.call(
            Some(&sid),
            "Input.dispatchMouseEvent",
            json!({"type": "mousePressed", "x": x, "y": y, "button": "left", "clickCount": 1}),
        )?;
        self.call(
            Some(&sid),
            "Input.dispatchMouseEvent",
            json!({"type": "mouseReleased", "x": x, "y": y, "button": "left", "clickCount": 1}),
        )?;
        Ok(())
    }

    /// Insert text the way the browser does for a keystroke, over CDP.
    ///
    /// Assigning `el.value` and firing an `input` event does not reach a React
    /// component: React installs a value tracker on the node, so a direct
    /// assignment is recorded as already-seen and `onChange` never runs. The
    /// page then still believes the field is empty — its submit stays disabled
    /// and an agent retypes forever. `Input.insertText` goes through the same
    /// path a keypress does, which no framework can miss.
    fn insert_text(&mut self, text: &str) -> Result<(), String> {
        let sid = self.session_id.clone();
        self.call(Some(&sid), "Input.insertText", json!({ "text": text }))?;
        Ok(())
    }

    /// Focus a field by selector or label, without changing its value.
    ///
    /// The finder mirrors `type_once`'s, so "the field browser_type would have
    /// filled" and "the field this key goes to" are the same field.
    fn focus_field(&mut self, selector: Option<&str>, label: Option<&str>) -> Result<String, String> {
        let finder = if let Some(sel) = selector.filter(|s| !s.is_empty()) {
            format!("document.querySelector({})", serde_json::to_string(sel).unwrap_or_default())
        } else if let Some(lbl) = label.filter(|l| !l.is_empty()) {
            format!(
                r#"(function(){{
                    var want={};
                    var fields=[].slice.call(document.querySelectorAll("input,textarea,select,[contenteditable=''],[contenteditable=true]"));
                    var t=function(e){{return ((e.getAttribute&&(e.getAttribute('aria-label')||e.getAttribute('placeholder')||e.getAttribute('name')))||'').toLowerCase();}};
                    var w=want.toLowerCase();
                    return fields.find(function(e){{return t(e).indexOf(w)>=0;}})||null;
                }})()"#,
                serde_json::to_string(lbl).unwrap_or_default()
            )
        } else {
            "null".to_string()
        };
        let js = format!(
            r#"(function(){{var el={finder};if(!el)return "NONE";
               el.scrollIntoView({{block:'center'}});el.focus();return "OK";}})()"#
        );
        let r = self.eval(&js)?;
        let what = selector.or(label).unwrap_or("(focused element)");
        if r.trim_matches('"') == "OK" {
            Ok(what.to_string())
        } else {
            let d = self.digest().unwrap_or_default();
            Err(trf!(
                "未找到要聚焦的元素:{}。页面上的可交互元素:\n{}",
                "No element to focus matched: {}. Interactive elements on this page:\n{}",
                what,
                d
            ))
        }
    }

    /// Send one key the way a keyboard does: down, then up.
    ///
    /// `Input.insertText` (what browser_type uses) puts characters in a field
    /// and nothing else — no keydown reaches the page, which is correct for
    /// filling a form and useless for everything a key MEANS. Enter submits,
    /// Escape dismisses, Tab moves on, the arrows walk a combobox, Ctrl+A
    /// selects: none of those are text, and none of them were reachable.
    fn dispatch_key(&mut self, k: &KeyStroke) -> Result<(), String> {
        let sid = self.session_id.clone();
        for phase in ["keyDown", "keyUp"] {
            // `windowsVirtualKeyCode` only. Its sibling `nativeVirtualKeyCode`
            // is the HOST's code, not Windows': sending the Windows value for
            // Escape (27) told a Mac it was the Minus key, and Chrome answered
            // one Escape with 3764 further keydowns in 470 ms. One number that
            // means different keys on different machines is worse than none.
            let mut ev = json!({
                "type": phase,
                "key": k.key,
                "code": k.code,
                "windowsVirtualKeyCode": k.vk,
                "modifiers": k.modifiers,
            });
            // Only the press inserts; repeating the text on release would type
            // everything twice.
            if phase == "keyDown" {
                if let Some(t) = &k.text {
                    ev["text"] = json!(t);
                    ev["unmodifiedText"] = json!(t);
                }
            }
            self.call(Some(&sid), "Input.dispatchKeyEvent", ev)?;
        }
        Ok(())
    }

    /// Press keys in order, optionally focusing a field first.
    fn press_keys(
        &mut self,
        keys: &[String],
        selector: Option<&str>,
        label: Option<&str>,
    ) -> Result<String, String> {
        let strokes: Vec<(String, KeyStroke)> = keys
            .iter()
            .map(|spec| {
                parse_key(spec)
                    .map(|k| (spec.clone(), k))
                    .ok_or_else(|| {
                        trf!(
                            "无法识别的按键 {:?}。可用:Enter/Tab/Escape/Backspace/Delete/Space/方向键/Home/End/PageUp/PageDown、单个字母数字,可加 Ctrl+ Shift+ Alt+ Cmd+ 前缀",
                            "unrecognized key {:?}. Available: Enter/Tab/Escape/Backspace/Delete/Space/arrows/Home/End/PageUp/PageDown, or one letter or digit, each optionally prefixed with Ctrl+ Shift+ Alt+ Cmd+",
                            spec
                        )
                    })
            })
            .collect::<Result<_, String>>()?;

        // Focusing is optional: with no target the keys go wherever the page's
        // focus already is, which is what a person pressing Escape means.
        let focused = if selector.is_some() || label.is_some() {
            Some(self.focus_field(selector, label)?)
        } else {
            None
        };
        for (_, k) in &strokes {
            self.dispatch_key(k)?;
        }
        // The same settle typing gets: a key is far MORE likely than typing to
        // start something (a submit, a route change, a dialog), so reporting
        // the page before it lands would describe the page the key replaced.
        std::thread::sleep(Duration::from_millis(250));
        self.pump_pending();
        self.wait_settled(2500, 300);
        let rich = self.rich_digest(3500).unwrap_or_default();
        let pressed = strokes.iter().map(|(s, _)| s.as_str()).collect::<Vec<_>>().join(", ");
        Ok(match focused {
            Some(what) => trf!(
                "已在 {} 上按下 {}\n\n{}",
                "Pressed {1} on {0}\n\n{2}",
                what,
                pressed,
                rich
            ),
            None => trf!("已按下 {}\n\n{}", "Pressed {}\n\n{}", pressed, rich),
        })
    }

    /// Where the element found by the last locate actually is, measured as
    /// late as possible and checked against what is really under the point.
    ///
    /// Measuring and clicking are two round trips. On a page that scrolls or
    /// animates in between — a card sliding in, a popover settling, a long
    /// list smooth-scrolling to the target — the element has moved by the time
    /// the mouse event is dispatched, so the click lands on nothing and still
    /// reports success. The agent then sees an unchanged page and tries again
    /// forever. Re-measure just before dispatching, confirm the point really
    /// hits the element, and give an animation a couple of chances to finish.
    /// Dispatch the click and check that the intended element actually got it.
    ///
    /// A coordinate measured a moment ago can be wrong by the time the event
    /// is sent: the page reflows, a panel finishes animating in, a scroll
    /// container snaps back. The event then lands on whatever now occupies
    /// that spot, and the tool reports a success that did something else
    /// entirely — the failure that leaves an agent clicking the same button
    /// forever because it is told, every time, that the click worked. So arm
    /// the target with a listener, click, and ask whether it fired.
    fn click_confirmed(&mut self, pre_blockers: &mut Option<String>) -> Result<&'static str, String> {
        /// Records both whether the target got the click and what did, so a
        /// failure can say what is in the way instead of just "no".
        const ARM: &str = r#"(function(){
            var e=window.__chatyLast;
            if(!e||!e.isConnected) return 'GONE';
            window.__chatyHit=0; window.__chatyGot='';
            var on=function(){ window.__chatyHit=1; e.removeEventListener('click',on,true); };
            e.addEventListener('click',on,true);
            var doc=function(ev){
                var t=ev.target||{};
                var c=(t.className&&(t.className+'').split(' ')[0])||'';
                window.__chatyGot=(t.tagName||'?')+(c?('.'+c):'');
                document.removeEventListener('click',doc,true);
            };
            document.addEventListener('click',doc,true);
            return 'ARMED';
        })()"#;
        // A full navigation throws the page's globals away, so `undefined` is
        // not a miss — it is the click having worked well enough to leave.
        const CHECK: &str = r#"(function(){
            if(typeof window.__chatyHit==='undefined') return 'NAV';
            return window.__chatyHit?'HIT':('MISS:'+(window.__chatyGot||'nothing'));
        })()"#;
        let mut missed = String::new();
        for attempt in 0..3 {
            let Some((x, y)) = self.settled_click_point() else {
                return Ok("NOT_FOUND");
            };
            if self.eval(ARM).unwrap_or_default().contains("GONE") {
                return Ok("NOT_FOUND");
            }
            if attempt == 0 {
                // Validity BEFORE the click decides whether a submit could
                // even fire. Checking after is wrong: a successful submit
                // often calls form.reset(), which makes required fields
                // empty (invalid) again and would fake a "blocked" report.
                *pre_blockers = self.form_blockers();
            }
            self.mouse_click(x, y)?;
            let got = self.eval(CHECK).unwrap_or_default();
            let got = got.trim_matches('"');
            if got == "HIT" || got == "NAV" {
                return Ok("OK");
            }
            missed = got.trim_start_matches("MISS:").to_string();
        }
        self.last_click_blocker = (!missed.is_empty()).then_some(missed);
        Ok("BLOCKED")
    }

    fn settled_click_point(&mut self) -> Option<(f64, f64)> {
        const MEASURE: &str = r#"(function(){
            var e=window.__chatyLast; if(!e) return 'NOT_FOUND';
            var r=e.getBoundingClientRect();
            if(r.width<2||r.height<2) return 'NOT_FOUND';
            if(r.top<0||r.bottom>innerHeight||r.left<0||r.right>innerWidth){
                // 'instant': a site with scroll-behavior:smooth would otherwise
                // hand back the rect from before the scroll had happened.
                try{ e.scrollIntoView({block:'center',behavior:'instant'}); }
                catch(_){ e.scrollIntoView({block:'center'}); }
                r=e.getBoundingClientRect();
            }
            var x=Math.round(r.left+r.width/2), y=Math.round(r.top+r.height/2);
            var at=document.elementFromPoint(x,y);
            var ok=!!at&&(at===e||e.contains(at)||at.contains(e));
            return JSON.stringify({x:x,y:y,ok:ok});
        })()"#;
        // Two things have to hold before a coordinate is worth clicking: the
        // point must hit the element, and it must have stopped moving. A
        // popover, modal or toast that is still animating in reports a
        // perfectly valid rect that is stale by the time the event is
        // dispatched — the click then lands on whatever occupies that spot,
        // which is how a "successful" click ends up dismissing the very panel
        // it was aiming at. Same point twice in a row means the motion is over.
        const TOL: f64 = 2.0;
        let mut prev: Option<(f64, f64)> = None;
        let mut moving: Option<(f64, f64)> = None;
        for attempt in 0..6 {
            std::thread::sleep(Duration::from_millis(if attempt == 0 { 60 } else { 90 }));
            let Ok(raw) = self.eval(MEASURE) else { continue };
            let raw = raw.trim_matches('"').replace("\\\"", "\"");
            let Ok(v) = serde_json::from_str::<Value>(&raw) else { continue };
            let (Some(x), Some(y)) = (v.get("x").and_then(|n| n.as_f64()), v.get("y").and_then(|n| n.as_f64()))
            else { continue };
            let on_target = v.get("ok").and_then(|b| b.as_bool()).unwrap_or(false);
            if on_target {
                if let Some((px, py)) = prev {
                    if (px - x).abs() <= TOL && (py - y).abs() <= TOL {
                        return Some((x, y));
                    }
                }
                moving = Some((x, y));
            }
            prev = Some((x, y));
        }
        // Never fall back to a point the hit test rejected. Clicking a
        // coordinate known to belong to something else is worse than saying so:
        // it reports success while doing something the agent never asked for,
        // and the agent, told it worked, has no reason to try another route.
        // A target that hits but never settles is still worth a try.
        moving
    }

    /// Click by visible text or CSS selector, then hand back the fresh page
    /// state (visible text + elements). Single-step wrapper over `click_once`.
    fn click(&mut self, selector: Option<&str>, text: Option<&str>) -> Result<String, String> {
        let label = self.click_once(selector, text)?;
        let where_ = self.eval("document.title+' — '+location.href").unwrap_or_default();
        let rich = self.rich_digest(3500).unwrap_or_default();
        Ok(trf!(
            "已点击:{}\n点击后当前页面:{}\n\n{}",
            "Clicked: {}\nPage after the click: {}\n\n{}",
            label,
            where_.trim_matches('"'),
            rich
        ))
    }

    /// Click a SEQUENCE of targets in one call (form flows, multi-step wizards)
    /// — real mouse events with a short settle between each. Stops at the first
    /// failure and reports how far it got; on success returns ONE fresh page
    /// state at the end (not after every click) to keep the result compact.
    fn click_seq(&mut self, steps: &[(Option<String>, Option<String>)]) -> Result<String, String> {
        let mut done: Vec<String> = Vec::new();
        for (i, (sel, text)) in steps.iter().enumerate() {
            match self.click_once(sel.as_deref(), text.as_deref()) {
                Ok(label) => done.push(label),
                Err(e) => {
                    let rich = self.rich_digest(3000).unwrap_or_default();
                    return Ok(trf!(
                        "顺序点击:成功 {} 步 [{}],第 {} 步失败:{}\n\n{}",
                        "Click sequence: {} succeeded [{}], step {} failed: {}\n\n{}",
                        done.len(),
                        done.join(" → "),
                        i + 1,
                        e,
                        rich
                    ));
                }
            }
        }
        let rich = self.rich_digest(3500).unwrap_or_default();
        Ok(trf!(
            "已依次点击 {} 处:{}\n\n{}",
            "Clicked {} targets in order: {}\n\n{}",
            done.len(),
            done.join(" → "),
            rich
        ))
    }

    /// Locate + real-mouse-click a single element. Returns the matched label on
    /// success. Two-phase: JS locates the element (exact visible-text match
    /// first, then prefix, then substring — visible elements only, so "Save"
    /// hits the button labelled exactly "Save", not "Save All"), scrolls it into
    /// view and reports its center; then a REAL mouse click lands on that point.
    fn click_once(&mut self, selector: Option<&str>, text: Option<&str>) -> Result<String, String> {
        if text.is_none_or(str::is_empty) {
            if let Some(words) = self.words_instead(selector) {
                return self.click_once(None, Some(&words));
            }
        }
        let js = if let Some(txt) = text.filter(|t| !t.is_empty()) {
            format!(
                r#"(function(){{
                    {FIELD_NAME_JS}
                    var t={txt}.trim().replace(/\s+/g,' ').toLowerCase();
                    var els=[].slice.call(document.querySelectorAll("a,button,[role=button],[role=link],[role=menuitem],[role=tab],[role=radio],[role=checkbox],[role=switch],[role=option],[role=menuitemradio],[role=menuitemcheckbox],[role=treeitem],input,textarea,select,summary,[tabindex],[contenteditable=''],[contenteditable=true],input[type=submit],input[type=button],[onclick],label"));
                    function vis(e){{var r=e.getBoundingClientRect();if(r.width<2||r.height<2)return false;var s=getComputedStyle(e);return s.visibility!=='hidden'&&s.display!=='none'&&s.pointerEvents!=='none';}}
                    // Match the visible text OR the aria-label: the page
                    // digest surfaces aria-labels for glyph-only buttons, so
                    // the model clicks by the label it was shown.
                    function txts(e){{var a=[];function ad(s){{s=((s||'')+'').trim().replace(/\s+/g,' ').toLowerCase();if(s)a.push(s);}}ad(e.innerText||e.textContent||e.value);ad(e.getAttribute('aria-label'));return a;}}
                    // Priority when several elements share the same text (e.g. a
                    // nav "Login" LINK vs the form's "Login" SUBMIT button): the
                    // actionable control wins over a plain link, so clicking
                    // "Login"/"Submit"/"Search" fires the form, not a same-named
                    // link that just reloads.
                    function rank(e){{var tag=e.tagName.toLowerCase(),ty=(e.type||'').toLowerCase();
                        if(ty==='submit')return 0;
                        if(tag==='button'||e.getAttribute('role')==='button'||ty==='button')return 1;
                        return 2;}}
                    var cand=els.filter(vis);
                    // How much text an element carries beyond what was asked
                    // for. Anything WRAPPING the control matches the same
                    // substring and carries the whole panel with it, so
                    // without this the click lands on a container and the
                    // control the agent named never hears about it.
                    function tight(e){{var b=1e9;txts(e).forEach(function(s){{
                        if(s.indexOf(t)>=0&&s.length<b)b=s.length;}});return b;}}
                    function pick(pred){{var m=cand.filter(pred);if(!m.length)return null;
                        m.sort(function(a,b){{return (tight(a)-tight(b))||(rank(a)-rank(b));}});return m[0];}}
                    // A choice in a list usually wears a badge the page put
                    // there — "1", "2)", "3." — while the page TEXT the agent
                    // read shows only the words. Comparing with the badge off
                    // both sides makes "jolie" find the row labelled "2 jolie",
                    // and "2 jolie" find a row labelled just "jolie".
                    function bare(s){{return s.replace(/^\s*\d{{1,2}}\s*[.)\]:、,]?\s+/,'');}}
                    function find(t){{var tb=bare(t);
                        return pick(function(e){{return txts(e).some(function(s){{return s===t;}});}})
                          ||pick(function(e){{return txts(e).some(function(s){{return bare(s)===tb;}});}})
                          ||pick(function(e){{return txts(e).some(function(s){{return s.lastIndexOf(t,0)===0;}});}})
                          ||pick(function(e){{return txts(e).some(function(s){{return s.indexOf(t)>=0;}});}});}}
                    var hit=find(t);
                    // "开始按钮", "the Save button": the words on it, and then
                    // what it is. A 4B pressed that, was told there was none,
                    // and read the page seven times to find out why.
                    if(!hit){{
                        var kind=t.replace(/^the\s+/,'').replace(/^["'“「](.*)["'”」]/,'$1').replace(/\s*(按钮|链接|选项卡|标签页|复选框|开关|button|link|tab|checkbox|toggle|switch)$/,'').replace(/^["'“「](.*)["'”」]$/,'$1').trim();
                        if(kind&&kind!==t){{t=kind;hit=find(t);}}
                    }}
                    // The same words, spaced or bracketed otherwise.
                    var g=gist(t);
                    if(!hit&&g)hit=pick(function(e){{return txts(e).some(function(s){{return gist(s)===g;}});}});
                    // A field goes by the words beside it, here as in the
                    // listing: a click on them is a click into it. Words that
                    // belong to no field of their own swallowed the click, and
                    // what was typed next had nowhere to go.
                    if(!hit||(hit.tagName==='LABEL'&&!hit.control)){{
                        var w=hit?txts(hit)[0]:t;
                        var fs=cand.filter(function(e){{return /^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName)||e.isContentEditable;}})
                            .map(function(e){{return {{e:e,n:((fieldName(e)||e.placeholder||'')+'').replace(/\s+/g,' ').trim().toLowerCase()}};}});
                        var f=fs.find(function(x){{return x.n===w;}})||fs.find(function(x){{return x.n&&x.n.indexOf(w)>=0;}})
                            ||fs.find(function(x){{return gist(w)&&gist(x.n)===gist(w);}});
                        if(f){{if(f.e.tagName==='SELECT')return 'IS_SELECT';hit=f.e;}}
                    }}
                    // Words that are on the page and in no control: clicked all
                    // the same, as a person would. What hears a click need not
                    // look like a button, and what does not is said to
                    // (clicked_is_wired); "not found" sent a 9B through the
                    // page nine times for a heading it could see.
                    if(!hit&&g){{
                        var best=1e9;
                        [].forEach.call(document.body.querySelectorAll('*'),function(e){{
                            if(/^(SCRIPT|STYLE|HTML|BODY|OPTION)$/.test(e.tagName)||!vis(e)||gist(e.innerText)!==g)return;
                            var r=e.getBoundingClientRect(),a=r.width*r.height;if(a<=best){{best=a;hit=e;}}
                        }});
                    }}
                    if(!hit)return 'NOT_FOUND';
                    // A disabled control swallows the click and changes
                    // nothing. Reported as a success it reads as "it worked",
                    // and the agent clicks it again, and again.
                    if(hit.disabled||hit.getAttribute('aria-disabled')==='true') return 'DISABLED';
                    window.__chatyLast=hit; // anchor for the "near this element" digest
                    window.__chatyFilled=null;
                    // Only scroll when the target is actually out of view, and
                    // never smoothly: scrolling a page that does not need it
                    // sets off scroll-snap and reveal animations, which move
                    // the target out from under the coordinate we are about to
                    // click. Left alone, a visible element stays put.
                    var rr=hit.getBoundingClientRect();
                    if(rr.top<0||rr.bottom>innerHeight||rr.left<0||rr.right>innerWidth){{
                        try{{ hit.scrollIntoView({{block:'center',behavior:'instant'}}); }}
                        catch(_){{ hit.scrollIntoView({{block:'center'}}); }}
                    }}
                    return 'FOUND';
                }})()"#,
                txt = json!(txt)
            )
        } else {
            let sel = selector.unwrap_or("");
            format!(
                r#"(function(){{
                    var el=null;try{{el=document.querySelector({sel});}}catch(_){{}}
                    if(!el)return 'NOT_FOUND';
                    if(el.tagName==='SELECT')return 'IS_SELECT';
                    window.__chatyLast=el;
                    window.__chatyFilled=null;
                    el.scrollIntoView({{block:'center'}});
                    return 'FOUND';
                }})()"#,
                sel = json!(sel)
            )
        };
        let label = text.filter(|t| !t.is_empty()).unwrap_or_else(|| selector.unwrap_or(""));
        if label.is_empty() {
            let d = self.digest().unwrap_or_default();
            return Err(trf!(
                "browser_click 需要 \"text\"(优先,按可见文字)或 \"selector\"。当前页面可点击的元素:\n{}",
                "browser_click needs \"text\" (preferred — the visible label) or \"selector\". Clickable elements on this page:\n{}",
                d
            ));
        }
        // A navigation left over from the previous tool call must not eat this
        // click. Ask the page whether it is ready instead of assuming a fixed
        // wait: ready is the normal case and now costs one cheap round trip.
        for _ in 0..8 {
            if self.eval("document.readyState").unwrap_or_default().contains("complete") {
                break;
            }
            std::thread::sleep(Duration::from_millis(80));
        }
        self.install_settle(); // so we can tell when this click's work finishes
        let mut pre_blockers: Option<String> = None;
        let found = self.eval(&js)?;
        let found = found.trim_matches('"');
        let clicked = if found == "NOT_FOUND" {
            "NOT_FOUND"
        } else if found == "IS_SELECT" {
            "IS_SELECT"
        } else if found == "DISABLED" {
            "DISABLED"
        } else {
            self.click_confirmed(&mut pre_blockers)?
        };
        match clicked {
            "OK" => {
                // A click may navigate (submit/login/next). Let it settle, then
                // if a navigation is in flight, wait for the destination to be
                // ready — otherwise the digest would show the OLD page and the
                // model would wrongly re-click (over-clicking Login/Next).
                // Just enough for the event to reach the page's handlers; the
                // real waiting is `wait_settled` below, which has its own floor.
                std::thread::sleep(Duration::from_millis(40));
                self.pump_pending();
                for _ in 0..12 {
                    let ready = self
                        .eval("document.readyState")
                        .unwrap_or_default();
                    if ready.contains("complete") {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(150));
                    self.pump_pending();
                }
                // Same-document work (AJAX submit → "Thank you", SPA route
                // change, spinner → result) never touches readyState, so wait
                // for the page to actually go quiet before the caller reads it.
                self.wait_settled(6000, 400);
                // The clicked control sat in a form that already failed native
                // validation, so no submit could have fired — name the fields.
                // (Not gated on "did the page react?": that is a false positive
                // on sites with scroll-reveal animations, whose class toggles
                // fire on every scroll.)
                if let Some(bad) = pre_blockers {
                    return Ok(trf!(
                        "{}(注意:该表单未通过浏览器校验,提交没有真正发出。先修正这些字段再点提交 → {})",
                        "{} (note: this form fails browser validation, so the submit never fired. Fix these fields, then click submit again → {})",
                        label,
                        bad
                    ));
                }
                if !self.clicked_is_wired() {
                    return Ok(trf!(
                        "{}(注意:它和包着它的元素都没有绑定点击事件,点它不会有任何作用——页面代码里还没有给它接上功能)",
                        "{} (note: neither it nor anything around it has a click handler, so clicking it does nothing — the page's code has not wired it up)",
                        label
                    ));
                }
                Ok(label.to_string())
            }
            "DISABLED" => {
                let rich = self.rich_digest(2500).unwrap_or_default();
                Err(trf!(
                    "\"{}\" 现在是禁用状态,点它不会有任何反应。它通常要等某个前置条件满足才会变亮——先把该填的填完/该选的选上(下面是当前页面状态),再点它:\n\n{}",
                    "\"{}\" is disabled right now — clicking it does nothing. Something has to happen before it goes live: finish the field or choice it is waiting on (the page state is below), then click it:\n\n{}",
                    label,
                    rich
                ))
            }
            "BLOCKED" => {
                let what = self.last_click_blocker.take().unwrap_or_default();
                let d = self.digest().unwrap_or_default();
                Err(trf!(
                    "点了 \"{}\",但事件没有到达它{}。它多半被浮层/弹窗/Cookie 横幅挡住了,或者页面在点击时还在动。先关掉挡住的东西,或换个目标:\n{}",
                    "Clicked \"{}\" but the event never reached it{}. Something is covering it — an overlay, dialog or cookie banner — or the page was still moving. Dismiss what's on top, or pick a different target:\n{}",
                    label,
                    if what.is_empty() { String::new() } else { trf!("(实际收到点击的是 {})", " (it landed on {} instead)", what) },
                    d
                ))
            }
            "IS_SELECT" => Err(trf!(
                "这是下拉框,点击不会展开选项。改用 browser_type 选择:{} 填 \"{}\",text 填选项的可见文字。",
                "That's a <select> — clicking won't open it. Choose with browser_type instead: {} \"{}\", text = the option's visible label.",
                if text.is_some_and(|t| !t.is_empty()) { "label" } else { "selector" },
                label
            )),
            _ => {
                let d = self.digest().unwrap_or_default();
                Err(trf!(
                    "未找到可点击的元素:{}。用下面清单里的准确文字重试:\n{}",
                    "No clickable element matched: {}. Retry with the exact text from this list:\n{}",
                    label,
                    d
                ))
            }
        }
    }

    /// Type into a field, then hand back the fresh page state (validation /
    /// rules that just appeared). Single-step wrapper over `type_once`.
    fn type_text(&mut self, selector: Option<&str>, text: &str, label: Option<&str>) -> Result<String, String> {
        let what = self.type_once(selector, text, label)?;
        let rich = self.rich_digest(3500).unwrap_or_default();
        Ok(trf!("已输入 → {}\n\n{}", "Typed → {}\n\n{}", what, rich))
    }

    /// Fill a SEQUENCE of fields in one call (a whole form at once). Stops at the
    /// first failure; returns ONE fresh page state at the end.
    fn type_seq(&mut self, steps: &[(Option<String>, Option<String>, String)]) -> Result<String, String> {
        let mut done: Vec<String> = Vec::new();
        for (i, (sel, label, text)) in steps.iter().enumerate() {
            match self.type_once(sel.as_deref(), text, label.as_deref()) {
                Ok(what) => done.push(what),
                Err(e) => {
                    let rich = self.rich_digest(3000).unwrap_or_default();
                    return Ok(trf!(
                        "顺序输入:成功 {} 个字段 [{}],第 {} 个失败:{}\n\n{}",
                        "Type sequence: {} fields filled [{}], field {} failed: {}\n\n{}",
                        done.len(),
                        done.join(", "),
                        i + 1,
                        e,
                        rich
                    ));
                }
            }
        }
        let rich = self.rich_digest(3500).unwrap_or_default();
        Ok(trf!(
            "已依次填写 {} 个字段:{}\n\n{}",
            "Filled {} fields in order: {}\n\n{}",
            done.len(),
            done.join(", "),
            rich
        ))
    }

    /// Set one field's value (no digest). Returns the field label on success.
    /// Matches by CSS selector, label/placeholder text, or the page's single
    /// obvious text field; supports contenteditable.
    /// The words a selector names its element by, where it finds nothing as
    /// it is written.
    fn words_instead(&mut self, selector: Option<&str>) -> Option<String> {
        let sel = selector.filter(|s| !s.trim().is_empty())?;
        let words = words_in_selector(sel)?;
        (!self.selects(sel)).then_some(words)
    }

    /// Whether a selector finds anything; one that is no CSS does not.
    fn selects(&mut self, selector: &str) -> bool {
        let js = format!("(function(){{try{{return document.querySelector({})?'yes':'no'}}catch(_){{return 'no'}}}})()", json!(selector));
        self.eval(&js).unwrap_or_default().contains("yes")
    }

    fn type_once(&mut self, selector: Option<&str>, text: &str, label: Option<&str>) -> Result<String, String> {
        if let Some(words) = self.words_instead(selector) {
            return self.type_once(None, text, Some(&words));
        }
        // Both given and the selector finds nothing: the name may.
        if let (Some(sel), Some(_)) = (selector.filter(|s| !s.is_empty()), label.filter(|l| !l.is_empty())) {
            if !self.selects(sel) {
                return self.type_once(None, text, label);
            }
        }
        // The finder also considers contenteditable regions (rich editors,
        // some game/note inputs) alongside form fields.
        let finder = if let Some(sel) = selector.filter(|s| !s.is_empty()) {
            format!("(function(){{try{{return document.querySelector({})}}catch(_){{return null}}}})()", json!(sel))
        } else if let Some(lbl) = label.filter(|l| !l.is_empty()) {
            format!(
                r##"(function(){{
                    {FIELD_NAME_JS}
                    function c(s){{return ((s||'')+'').replace(/\s+/g,' ').trim().toLowerCase();}}
                    var l=c({lbl});
                    var fields=[].slice.call(document.querySelectorAll("input,textarea,select,[contenteditable=''],[contenteditable=true]"));
                    // On screen first: a page keeps hidden twins of its forms.
                    var seen=function(f){{var r=f.getBoundingClientRect();return r.width>1&&r.height>1?0:1;}};
                    fields.sort(function(a,b){{return seen(a)-seen(b);}});
                    function hints(f){{return [fieldName(f),f.placeholder,f.name,f.id,f.getAttribute('aria-label')].map(c).filter(Boolean);}}
                    function by(w){{
                        return fields.find(function(f){{return hints(f).indexOf(w)>=0;}})
                            ||fields.find(function(f){{return hints(f).some(function(h){{return h.indexOf(w)>=0;}});}});
                    }}
                    var hit=l&&by(l);
                    // "工作时长输入框", "the email field": what it is, after its name.
                    var bare=l.replace(/^(the|a)\s+/,'').replace(/\s*(输入框|文本框|搜索框|下拉框|选择框|input|text ?box|text ?field|field|box|dropdown)$/,'').trim();
                    if(!hit&&bare&&bare!==l)hit=by(bare);
                    // The same words, spaced or bracketed otherwise. Where the page
                    // says "专注(分钟)" Qwen3.5 9B writes "专注 (分钟)", and was
                    // refused until the turn was paused.
                    [l,bare].forEach(function(w){{var g=gist(w);if(hit||!g)return;
                        hit=fields.find(function(f){{return hints(f).some(function(h){{return gist(h)===g;}});}})
                            ||fields.find(function(f){{return hints(f).some(function(h){{return gist(h).indexOf(g)>=0;}});}});}});
                    // A selector in the label's place.
                    if(!hit&&/^[a-z]*[#.\[]/i.test(l))try{{var q=document.querySelector({lbl}.trim());if(q&&fields.indexOf(q)>=0)hit=q;}}catch(_){{}}
                    return hit||null;
                }})()"##,
                lbl = json!(lbl)
            )
        } else {
            // No selector/label: the field that was just clicked, as for a
            // person (once: what comes after it is another field's), or the
            // single obvious text field (many single-input pages/games — one
            // textarea/input/editable — need no locator).
            r#"(function(){
                var ok="textarea,select,input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]):not([type=reset]):not([type=image]):not([type=file]):not([type=hidden]):not([type=range]):not([type=color]),[contenteditable=''],[contenteditable=true]";
                var last=window.__chatyLast;last=last&&(last.control||last);
                if(last&&last.isConnected&&last!==window.__chatyFilled&&last.matches(ok))return last;
                var f=[].slice.call(document.querySelectorAll(ok)).filter(function(e){var r=e.getBoundingClientRect();return r.width>1&&r.height>1&&e.tagName!=='SELECT';});
                return f.length===1?f[0]:null;
            })()"#.to_string()
        };
        let js = format!(
            r#"(function(){{
                var el={finder};
                if(!el)return 'NOT_FOUND';
                window.__chatyLast=el; // anchor for the "near this element" digest
                window.__chatyFilled=el;
                el.scrollIntoView({{block:'center'}});el.focus();
                var want=({val}+'').trim().toLowerCase();
                if(el.tagName==='SELECT'){{
                    // Dropdown: pick the option whose visible text or value
                    // matches (exact first, then prefix, then substring). You
                    // can't "type" into a <select>.
                    var opts=[].slice.call(el.options);
                    function t(o){{return (o.textContent||'').trim().toLowerCase();}}
                    var hit=opts.find(function(o){{return t(o)===want||(o.value||'').toLowerCase()===want;}})
                          ||opts.find(function(o){{return t(o).lastIndexOf(want,0)===0;}})
                          ||opts.find(function(o){{return want&&t(o).indexOf(want)>=0;}});
                    if(!hit)return 'NO_OPTION:'+opts.map(function(o){{return t(o);}}).filter(Boolean).slice(0,20).join(' | ');
                    el.value=hit.value;
                    el.dispatchEvent(new Event('input',{{bubbles:true}}));
                    el.dispatchEvent(new Event('change',{{bubbles:true}}));
                }} else if(el.isContentEditable){{
                    // Select what is there so the insertion replaces it.
                    var rg=document.createRange();rg.selectNodeContents(el);
                    var sl=window.getSelection();sl.removeAllRanges();sl.addRange(rg);
                    return 'FOCUSED';
                }} else {{
                    try{{el.setSelectionRange(0,(el.value||'').length);}}catch(_){{try{{el.select();}}catch(__){{}}}}
                    return 'FOCUSED';
                }}
                return 'OK';
            }})()"#,
            val = json!(text)
        );
        let named = selector.or(label).filter(|w| !w.is_empty());
        let r = self.eval(&js)?;
        // Which one it was, where the call did not say.
        let found = match named {
            Some(_) => None,
            None => self
                .eval(&format!("(function(){{{FIELD_NAME_JS}var e=window.__chatyFilled;return e?(fieldName(e)||e.placeholder||e.name||e.id||e.type||''):'';}})()"))
                .ok()
                .and_then(|v| serde_json::from_str::<String>(&v).ok().or(Some(v)))
                .filter(|v| !v.trim().is_empty()),
        };
        let only = found.unwrap_or_else(|| crate::agent::tr("页面上的输入框", "the page's field"));
        let what = named.unwrap_or(&only);
        let r = r.trim_matches('"');
        if r == "FOCUSED" {
            self.insert_text(text)?;
        }
        if r == "OK" || r == "FOCUSED" {
            std::thread::sleep(Duration::from_millis(250));
            self.pump_pending();
            // Typing can trigger async validation / autocomplete — let it land
            // so the digest shows the rule the model just tripped.
            self.wait_settled(2500, 300);
            Ok(what.to_string())
        } else if let Some(opts) = r.strip_prefix("NO_OPTION:") {
            // A <select> was found but no option matched — list the options so
            // the model retries with an exact one.
            Err(trf!(
                "下拉框「{}」里没有匹配「{}」的选项。可选项:{}",
                "Dropdown \"{}\" has no option matching \"{}\". Options: {}",
                what,
                text,
                opts.replace("\\|", "|")
            ))
        } else if let Some(words) = label.filter(|_| selector.is_none_or(str::is_empty)).and_then(|l| words_in_selector(l).filter(|w| w != l.trim())) {
            // A made-up selector where the name goes.
            self.type_once(None, text, Some(&words))
        } else if named.is_none() {
            // "No field matched: (none)" left it to guess what was missing:
            // Qwen3.5 9B put the right name under an argument of its own
            // making four times over.
            let d = self.digest().unwrap_or_default();
            Err(trf!(
                "页面上有不止一个输入框(或没有),而这次调用没有写要填哪一个。加上 label 参数,值用下面清单里输入框的名字:\n{}",
                "This page has more than one field (or none), and the call does not say which to fill. Add the label argument, with the field's name from this list:\n{}",
                d
            ))
        } else {
            let d = self.digest().unwrap_or_default();
            Err(trf!(
                "未找到输入框:{}。用 label 参数(不用 selector),值写下面清单里输入框的名字:\n{}",
                "No input field matched: {}. Use the label argument (not selector), with the field's name from this list:\n{}",
                what,
                d
            ))
        }
    }

    fn kill(&mut self) {
        let Some(child) = self.child.as_mut() else {
            // An adopted browser is not ours to signal — ask it to close
            // itself the way any CDP client would.
            let _ = self.call(None, "Browser.close", json!({}));
            return;
        };
        CHROME_PID
            .compare_exchange(
                child.id(),
                0,
                std::sync::atomic::Ordering::SeqCst,
                std::sync::atomic::Ordering::SeqCst,
            )
            .ok();
        let _ = child.kill();
        let _ = child.wait();
    }
}

fn set_read_timeout(ws: &Ws, d: Duration) {
    if let MaybeTlsStream::Plain(tcp) = ws.get_ref() {
        let _ = tcp.set_read_timeout(Some(d));
    }
}

/// Send a CDP method on a fresh WS (used during setup before we have a session).
fn cdp_call(
    ws: &mut Ws,
    next_id: &mut i64,
    session: Option<&str>,
    method: &str,
    params: Value,
) -> Result<Value, String> {
    let id = *next_id;
    *next_id += 1;
    let mut msg = json!({"id": id, "method": method, "params": params});
    if let Some(sid) = session {
        msg["sessionId"] = json!(sid);
    }
    ws.send(Message::Text(msg.to_string().into()))
        .map_err(|e| trf!("CDP 发送失败:{e}", "CDP send failed: {e}"))?;
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        if Instant::now() > deadline {
            return Err(trf!("CDP 初始化超时", "CDP setup timed out"));
        }
        match ws.read() {
            Ok(Message::Text(t)) => {
                if let Ok(v) = serde_json::from_str::<Value>(&t) {
                    if v.get("id").and_then(|x| x.as_i64()) == Some(id) {
                        if let Some(err) = v.get("error") {
                            return Err(trf!("CDP 报错:{}", "CDP error: {}", err["message"].as_str().unwrap_or("?")));
                        }
                        return Ok(v.get("result").cloned().unwrap_or(Value::Null));
                    }
                }
            }
            Ok(Message::Close(_)) => return Err(trf!("CDP 在初始化时断开", "CDP closed during setup")),
            Ok(_) => continue,
            Err(e) => return Err(trf!("CDP 读取失败:{e}", "CDP read failed: {e}")),
        }
    }
}

/// Best-effort human string for a CDP RemoteObject (console args / eval result).
/// `browser_eval`'s limits: how long a script may run, how long its promise is
/// waited for (each well inside the 30 s a CDP reply gets), and how much of
/// the result is returned — under the agent's own 12 000-character cap, with a
/// note that says what was cut and how to get the rest.
const EVAL_RUN_MS: u64 = 15_000;
const EVAL_AWAIT_MS: u64 = 20_000;
const EVAL_MAX: usize = 11_000;
const EVAL_GROUP: &str = "chaty-eval";
const EVAL_TIMEOUT_MARK: &str = "\u{0}chaty-eval-timeout\u{0}";
/// Race the result promise against the await limit.
const EVAL_SETTLE_JS: &str = r#"function(ms){ var p = this; return Promise.race([p, new Promise(function(r){ setTimeout(function(){ r('\u0000chaty-eval-timeout\u0000'); }, ms); })]); }"#;
/// An object as the agent should read it, called with `this` bound to it:
/// elements as their tag, attributes and text (not `{}`), node lists and sets
/// as lists, maps as objects, dates, errors and functions by name, cycles
/// marked — bounded in depth, length and total size.
const EVAL_SHOW_JS: &str = r#"function(){
  var seen = new WeakSet(), budget = 4000;
  function clip(x, n){ x = String(x); return x.length > n ? x.slice(0, n) + '…' : x; }
  function el(n){
    if (n.nodeType === 3) return '#text "' + clip(n.textContent.trim(), 80) + '"';
    if (n.nodeType !== 1) return '#' + String(n.nodeName).toLowerCase().replace(/^#/, '');
    var s = '<' + n.tagName.toLowerCase();
    var keep = ['id','class','name','type','href','src','role','aria-label','placeholder','for','alt','title'];
    for (var i = 0; i < keep.length; i++) { var v = n.getAttribute(keep[i]); if (v) s += ' ' + keep[i] + '="' + clip(v, 80) + '"'; }
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(n.tagName) && n.value) s += ' value="' + clip(n.value, 80) + '"';
    s += '>';
    var t = (n.innerText || n.textContent || '').replace(/\s+/g, ' ').trim();
    return t ? s + clip(t, 120) : s;
  }
  function walk(v, depth){
    if (--budget < 0) return '…';
    if (v === undefined) return '[undefined]';
    if (v === null || typeof v === 'boolean' || typeof v === 'string') return v;
    if (typeof v === 'number') return isFinite(v) ? v : String(v);
    if (typeof v === 'bigint') return v + 'n';
    if (typeof v === 'symbol') return v.toString();
    if (typeof v === 'function') return '[Function' + (v.name ? ' ' + v.name : '') + ']';
    if (typeof Node !== 'undefined' && v instanceof Node) return el(v);
    if (seen.has(v)) return '[Circular]';
    seen.add(v);
    if (v instanceof Date) return isNaN(v) ? 'Invalid Date' : v.toISOString();
    if (v instanceof RegExp) return String(v);
    if (v instanceof Error) return v.name + ': ' + v.message;
    if (typeof Window !== 'undefined' && v instanceof Window) return '[Window ' + v.location.href + ']';
    if (typeof Promise !== 'undefined' && v instanceof Promise) return '[Promise]';
    if (depth > 6) return Array.isArray(v) ? '[Array(' + v.length + ')]' : '[Object]';
    var list = null;
    if (Array.isArray(v) || (typeof NodeList !== 'undefined' && v instanceof NodeList) || (typeof HTMLCollection !== 'undefined' && v instanceof HTMLCollection) || ArrayBuffer.isView(v)) list = Array.prototype.slice.call(v);
    else if (v instanceof Set) list = Array.from(v);
    if (list) {
      var out = [];
      for (var i = 0; i < list.length && i < 200; i++) out.push(walk(list[i], depth + 1));
      if (list.length > 200) out.push('… ' + (list.length - 200) + ' more');
      return out;
    }
    var o = {}, k = 0;
    if (v instanceof Map) {
      v.forEach(function(val, key){ if (k++ < 200) o[typeof key === 'string' ? key : String(key)] = walk(val, depth + 1); });
      if (v.size > 200) o['…'] = (v.size - 200) + ' more';
      return o;
    }
    var keys = Object.keys(v);
    for (; k < keys.length && k < 200; k++) { try { o[keys[k]] = walk(v[keys[k]], depth + 1); } catch (e) { o[keys[k]] = '[unreadable]'; } }
    if (keys.length > 200) o['…'] = (keys.length - 200) + ' more keys';
    if (keys.length === 0 && v.constructor && v.constructor !== Object && v.constructor.name) return '[' + v.constructor.name + ']';
    return o;
  }
  var x = walk(this, 0);
  return typeof x === 'string' ? x : JSON.stringify(x, null, 2);
}"#;

/// The text of a CDP reply's exception, if it carries one.
fn exception_text(r: &Value) -> Option<String> {
    let exc = r.get("exceptionDetails")?;
    Some(
        exc["exception"]["description"]
            .as_str()
            .or_else(|| exc["text"].as_str())
            .unwrap_or("evaluation error")
            .to_string(),
    )
}

/// `browser_eval`'s result, cut to `EVAL_MAX` with a note saying so.
fn cap_eval(text: String) -> String {
    let n = text.chars().count();
    if n <= EVAL_MAX {
        return text;
    }
    let head: String = text.chars().take(EVAL_MAX).collect();
    head + &trf!(
        "\n…(结果共 {n} 字符,只显示前 {EVAL_MAX};要其余部分就把表达式缩小到需要的那一块)",
        "\n…(the result is {n} characters; the first {EVAL_MAX} are shown — narrow the expression to the part you need)"
    )
}

fn remote_object_to_string(o: &Value) -> String {
    if let Some(v) = o.get("value") {
        return match v {
            Value::String(s) => s.clone(),
            other => other.to_string(),
        };
    }
    if let Some(d) = o.get("description").and_then(|d| d.as_str()) {
        return d.to_string();
    }
    if let Some(u) = o.get("unserializableValue").and_then(|u| u.as_str()) {
        return u.to_string();
    }
    o.get("type").and_then(|t| t.as_str()).unwrap_or("undefined").to_string()
}

// ---- public API used by the agent tool commands ----

fn dispatch<T, F>(build: F) -> Result<T, String>
where
    F: FnOnce(Sender<Result<T, String>>) -> BrowserCmd,
{
    let tx = ensure()?;
    let (reply, rx) = std::sync::mpsc::channel();
    tx.send(build(reply)).map_err(|_| trf!("浏览器已关闭", "the browser is closed"))?;
    rx.recv().map_err(|_| trf!("浏览器无响应", "browser did not respond").to_string())?
}

pub fn navigate(url: &str) -> Result<String, String> {
    let ws = crate::agent::agent_get_workspace().map(std::path::PathBuf::from);
    let url = normalize_url(url, ws.as_deref())?;
    let target = url.clone();
    dispatch(|reply| BrowserCmd::Navigate { url, reply }).map_err(|e| nothing_listening(e, &target, ws.as_deref()))
}

/// A local address nothing is listening on: say so, and that a page in the
/// workspace opens from its file. The bare "navigation failed:
/// net::ERR_CONNECTION_REFUSED" sent models off to start a server — and where
/// none would start (no Python, no Node: issue #25, on Windows) they spent
/// the whole turn on it, for a page that never needed one.
fn nothing_listening(err: String, url: &str, ws: Option<&std::path::Path>) -> String {
    let local = url
        .strip_prefix("http://")
        .or_else(|| url.strip_prefix("https://"))
        .is_some_and(is_local_host);
    if !local || !err.contains("ERR_CONNECTION_REFUSED") {
        return err;
    }
    let pages = ws.map(workspace_pages).unwrap_or_default();
    let example = pages.first().cloned().unwrap_or_else(|| "index.html".to_string());
    let found = if pages.is_empty() {
        String::new()
    } else {
        trf!("工作区里的页面:{}。", "Pages in the workspace: {}. ", pages.join(", "))
    };
    format!(
        "{err}\n{}",
        trf!(
            "这个地址上没有服务在监听。{found}查看工作区里的页面不需要服务器:直接用文件路径打开,例如 browser_navigate {{\"url\": \"{example}\"}}。只有页面必须经 HTTP 才能运行时才需要服务器(用 bash_bg 启动,bg_output 确认它已在监听,再打开)。",
            "Nothing is listening at this address. {found}A page in the workspace needs no server: open it by its file path, e.g. browser_navigate {{\"url\": \"{example}\"}}. A server is needed only when the page cannot run from a file (start it with bash_bg, confirm with bg_output that it is listening, then open it)."
        )
    )
}

/// Up to three HTML pages in the workspace, by path from its root: index.html
/// first, the shallowest first — what `nothing_listening` offers to open.
fn workspace_pages(ws: &std::path::Path) -> Vec<String> {
    const SKIP: &[&str] = &[".git", "node_modules", ".venv", "__pycache__", "target"];
    let mut pages: Vec<String> = Vec::new();
    let mut stack = vec![(ws.to_path_buf(), 0u8)];
    let mut visited = 0usize;
    while let Some((dir, depth)) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for e in entries.flatten() {
            visited += 1;
            if visited > 5_000 {
                break;
            }
            let p = e.path();
            let name = e.file_name().to_string_lossy().to_string();
            if p.is_dir() {
                if depth < 2 && !name.starts_with('.') && !SKIP.contains(&name.as_str()) {
                    stack.push((p, depth + 1));
                }
            } else if name.to_ascii_lowercase().ends_with(".html") || name.to_ascii_lowercase().ends_with(".htm") {
                if let Ok(rel) = p.strip_prefix(ws) {
                    pages.push(rel.to_string_lossy().replace('\\', "/"));
                }
            }
        }
    }
    pages.sort_by_key(|p| {
        let name = p.rsplit('/').next().unwrap_or(p).to_ascii_lowercase();
        (!name.starts_with("index."), p.matches('/').count(), p.clone())
    });
    pages.truncate(3);
    pages
}

pub fn refresh() -> Result<String, String> {
    dispatch(|reply| BrowserCmd::Refresh { reply })
}

/// A capture only makes sense once a page is loaded. Models reach for
/// browser_screenshot to "verify" NATIVE app windows (session audit: a
/// calculator delivery tried it as a system-level screenshot) — the lazy
/// blank session must teach, not hand back an empty white capture.
pub(crate) fn page_loaded(url: &str) -> bool {
    !(url.is_empty() || url == "about:blank")
}

fn no_page_error() -> String {
    crate::agent::tr(
        "浏览器还没有打开任何页面。浏览器截图/快照只能拍到内嵌浏览器里的网页,拍不到系统屏幕或原生应用窗口——原生 GUI 的验证用「启动 + 存活检查」(见 mac-app 技能);网页则先 browser_navigate 打开页面再截。",
        "The browser has no page open. Browser screenshot/snapshot capture ONLY the embedded browser's web page — never the system screen or native app windows. Verify a native GUI with a launch + stay-alive check (see the mac-app skill); for web pages, browser_navigate first, then capture.",
    )
}

pub fn screenshot() -> Result<Vec<u8>, String> {
    dispatch(|reply| BrowserCmd::Screenshot { reply })
}

pub fn snapshot() -> Result<Vec<u8>, String> {
    dispatch(|reply| BrowserCmd::Snapshot { reply })
}

pub fn scroll_page(to: Option<String>, by: Option<f64>) -> Result<String, String> {
    dispatch(|reply| BrowserCmd::Scroll { to, by, reply })
}

/// `browser_eval` (see `eval_user`): console semantics, a body that
/// `return`s run as an async function, the result shown readably and bounded.
pub fn eval(expr: &str) -> Result<String, String> {
    let expr = expr.to_string();
    dispatch(|reply| BrowserCmd::Eval { expr, reply })
}

/// `browser_tabs`: list (default), new [url], select <index>, close [index] —
/// over the current Code session's tabs only.
pub fn tabs(action: &str, index: Option<usize>, url: Option<String>) -> Result<String, String> {
    let action = action.trim().to_ascii_lowercase();
    // A tab opened on an address takes it the way browser_navigate does.
    let url = match url.as_deref().map(str::trim).filter(|u| !u.is_empty()) {
        Some(u) => {
            let ws = crate::agent::agent_get_workspace().map(std::path::PathBuf::from);
            Some(normalize_url(u, ws.as_deref())?)
        }
        None => None,
    };
    dispatch(|reply| BrowserCmd::Tabs { action, index, url, reply })
}

/// Close a Code session's tabs — `browser_close`, and a session deleted. The
/// browser closes with them when no other session has a tab open. Never
/// starts a browser that is not running.
pub fn close_for(owner: &str) {
    let Some(tx) = BROWSER.lock().unwrap().as_ref().map(|(_, tx)| tx.clone()) else { return };
    let (done, wait) = std::sync::mpsc::channel();
    if tx.send(BrowserCmd::CloseOwner { owner: owner.to_string(), done }).is_ok() {
        let _ = wait.recv_timeout(Duration::from_secs(5));
    }
}

pub fn click(selector: Option<String>, text: Option<String>) -> Result<String, String> {
    dispatch(|reply| BrowserCmd::Click { selector, text, reply })
}

/// Click a sequence of targets in one call: Vec of (selector, text).
pub fn click_seq(steps: Vec<(Option<String>, Option<String>)>) -> Result<String, String> {
    dispatch(|reply| BrowserCmd::ClickSeq { steps, reply })
}

pub fn type_text(selector: Option<String>, label: Option<String>, text: String) -> Result<String, String> {
    dispatch(|reply| BrowserCmd::Type { selector, label, text, reply })
}

/// Fill a sequence of fields in one call: Vec of (selector, label, text).
pub fn type_seq(steps: Vec<(Option<String>, Option<String>, String)>) -> Result<String, String> {
    dispatch(|reply| BrowserCmd::TypeSeq { steps, reply })
}

/// Press keys, optionally focusing a field first.
pub fn press_keys(
    keys: Vec<String>,
    selector: Option<String>,
    label: Option<String>,
) -> Result<String, String> {
    dispatch(|reply| BrowserCmd::Key { keys, selector, label, reply })
}

pub fn console() -> Result<String, String> {
    dispatch(|reply| BrowserCmd::Console { reply })
}

pub fn read_page(selector: Option<String>) -> Result<String, String> {
    dispatch(|reply| BrowserCmd::Read { selector, reply })
}

/// One-shot, always-HEADLESS render of a URL → (PNG bytes, console text). Uses
/// a dedicated throwaway Chrome that never shows a window — for Canvas's
/// "see the current page" capture, which must not pop up the interactive
/// browser the user is watching in Code mode.
pub fn capture_headless(url: &str) -> Result<(Vec<u8>, String), String> {
    let mut s = BrowserSession::launch(true, false)?;
    let r = (|| {
        s.navigate(url)?;
        let png = s.screenshot()?;
        let console = s.drain_console();
        Ok((png, console))
    })();
    s.kill();
    r
}

/// Accept bare hosts and local file paths; default to https for schemeless hosts.
/// Extensions that mark an input as a FILE reference, never a domain guess —
/// `index.html` must not become `https://index.html` (a DNS error the model
/// retries forever); `example.com` must keep becoming a website.
const WEB_FILE_EXTS: &[&str] = &[
    "html", "htm", "xhtml", "svg", "pdf", "png", "jpg", "jpeg", "gif", "webp", "css", "js", "mjs",
    "json", "txt", "md", "csv", "mp4", "webm", "ico",
];

fn web_file_ext(u: &str) -> bool {
    let seg = u.rsplit(['/', '\\']).next().unwrap_or(u);
    match seg.rsplit_once('.') {
        Some((_, ext)) => WEB_FILE_EXTS.contains(&ext.to_ascii_lowercase().as_str()),
        None => false,
    }
}

/// Scheme-less local dev hosts (`localhost:8000`, `127.0.0.1:3000/app`) speak
/// plain http — an `https://` guess dies on TLS and loops the model.
fn is_local_host(u: &str) -> bool {
    let host_port = u.split('/').next().unwrap_or("");
    let host = if host_port.starts_with('[') {
        host_port.split(']').next().map(|h| format!("{h}]")).unwrap_or_default()
    } else {
        match host_port.rsplit_once(':') {
            Some((h, p)) if !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()) => h.to_string(),
            _ => host_port.to_string(),
        }
    };
    matches!(host.as_str(), "localhost" | "127.0.0.1" | "0.0.0.0" | "[::1]")
        || host.ends_with(".localhost")
}

/// file:// URL with the handful of characters that break URL parsing escaped.
pub(crate) fn file_url(p: &std::path::Path) -> String {
    let s = p
        .display()
        .to_string()
        .replace('%', "%25")
        .replace(' ', "%20")
        .replace('#', "%23")
        .replace('?', "%3F");
    format!("file://{s}")
}

/// Bounded workspace walk for a unique basename match: the model says
/// `index.html`, the file lives at `dist/index.html` — one hit resolves it,
/// several hits produce a disambiguation error instead of a wrong guess.
fn find_by_name(ws: &std::path::Path, name: &str) -> Vec<std::path::PathBuf> {
    const SKIP: &[&str] = &[".git", "node_modules", ".venv", "__pycache__", "target"];
    let mut stack = vec![ws.to_path_buf()];
    let mut hits = Vec::new();
    let mut visited = 0usize;
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for e in entries.flatten() {
            visited += 1;
            if visited > 20_000 || hits.len() >= 5 {
                return hits;
            }
            let p = e.path();
            let fname = e.file_name();
            let fname = fname.to_string_lossy();
            if p.is_dir() {
                if !SKIP.contains(&fname.as_ref()) {
                    stack.push(p);
                }
            } else if fname == name {
                hits.push(p);
            }
        }
    }
    hits
}

/// The words a made-up selector goes by: `text:Focus`, `text=Focus`,
/// `button:has-text("Save")`, `input[placeholder="City"]`, `专注时长`. Qwen3.5 9B
/// knew the field's name and wrote it three such ways, none of which finds
/// anything in a page.
fn words_in_selector(selector: &str) -> Option<String> {
    let sel = selector.trim();
    let quoted = |s: &str| s.trim().trim_matches(['"', '\'', '“', '”', '「', '」']).trim().to_string();
    let find = |re: &str| regex::Regex::new(re).unwrap().captures(sel).map(|c| quoted(&c[1]));
    find(r"(?i):(?:has-text|contains|text|text-is)\(\s*(.+?)\s*\)")
        .or_else(|| find(r"(?i)^(?:text|label|placeholder|name|aria-label)\s*[:=]\s*(.+)$"))
        .or_else(|| find(r"(?i)\[(?:placeholder|aria-label|title|label|name|value|text)\s*[*^$~|]?=\s*([^\]]+)\]"))
        // No CSS in it, and no tag's name: the words themselves.
        .or_else(|| {
            (!sel.contains(['#', '.', '[', '>', ':', '=', '*', ',']) && (sel.contains(' ') || !sel.is_ascii()))
                .then(|| quoted(sel))
        })
        .filter(|w| !w.is_empty())
}

/// Turn a model-supplied navigation target into a real URL. Resolution order
/// (each step preserved from the previous behavior unless noted):
/// scheme'd URLs pass through → bare localhost gets http:// → an existing
/// absolute path → WORKSPACE-relative (the agent's cwd is the workspace, not
/// the app process's; CWD-relative only without one) → a unique
/// basename match inside the workspace (new) → a file-looking name that
/// resolved nowhere is a plain-language error (new — it used to become
/// `https://index.html` and loop the model on DNS) → https:// guess.
fn normalize_url(u: &str, workspace: Option<&std::path::Path>) -> Result<String, String> {
    let u = u.trim();
    if u.starts_with("http://")
        || u.starts_with("https://")
        || u.starts_with("file://")
        || u.starts_with("about:")
        || u.starts_with("data:")
    {
        return Ok(u.to_string());
    }
    if is_local_host(u) {
        return Ok(format!("http://{u}"));
    }
    // An existing local file → file:// URL. A relative one is the workspace's
    // (below) before it is the process's: the agent run by another app starts
    // wherever that app does, and `index.html` opened that folder's.
    let p = std::path::Path::new(u);
    let here = || p.canonicalize().ok().map(|abs| file_url(&abs));
    if p.is_absolute() || workspace.is_none() {
        if let Some(url) = here() {
            return Ok(url);
        }
    }
    if let Some(ws) = workspace {
        if !p.is_absolute() {
            let joined = ws.join(u);
            if joined.exists() {
                if let Ok(abs) = joined.canonicalize() {
                    // `../`-escapes stay jailed: resolve only inside the workspace.
                    if abs.starts_with(ws) {
                        return Ok(file_url(&abs));
                    }
                }
            }
            if !u.contains(['/', '\\']) && web_file_ext(u) {
                let hits = find_by_name(ws, u);
                match hits.len() {
                    1 => {
                        if let Ok(abs) = hits[0].canonicalize() {
                            return Ok(file_url(&abs));
                        }
                    }
                    n if n > 1 => {
                        let shown = hits
                            .iter()
                            .filter_map(|h| h.strip_prefix(ws).ok())
                            .map(|h| h.display().to_string())
                            .collect::<Vec<_>>()
                            .join(", ");
                        return Err(crate::agent::tr(
                            &format!("工作区里有多个 {u}:{shown}。请用相对工作区的完整路径指明要打开哪一个。"),
                            &format!("Multiple files named {u} in the workspace: {shown}. Pass the full workspace-relative path of the one to open."),
                        ));
                    }
                    _ => {}
                }
            }
        }
    }
    if web_file_ext(u) {
        let ws_shown = workspace.map(|w| w.display().to_string()).unwrap_or_else(|| "-".into());
        return Err(crate::agent::tr(
            &format!(
                "找不到文件 {u}(工作区:{ws_shown})。请传工作区相对路径(如 dist/index.html)或绝对路径;网页地址请带 http(s)://。"
            ),
            &format!(
                "File not found: {u} (workspace: {ws_shown}). Pass a workspace-relative path (e.g. dist/index.html) or an absolute path; for websites include http(s)://."
            ),
        ));
    }
    Ok(format!("https://{u}"))
}

/// A self-cleaning temp directory (Chrome's throwaway profile).
mod tempdir {
    use std::path::{Path, PathBuf};

    pub struct Guard(PathBuf);
    impl Guard {
        pub fn new(prefix: &str) -> Self {
            let p = std::env::temp_dir().join(format!(
                "{prefix}-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_nanos())
                    .unwrap_or(0)
            ));
            let _ = std::fs::create_dir_all(&p);
            Guard(p)
        }
        pub fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for Guard {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
}

#[cfg(test)]
mod tests {
    /// A key event with the wrong virtual key code is delivered and ignored,
    /// which from the outside is indistinguishable from a page that did not
    /// react — so the table is pinned rather than trusted.
    #[test]
    fn key_specs_parse_into_what_the_protocol_needs() {
        use super::parse_key;

        // Enter carries a carriage return: without it a form does not submit,
        // which is the main reason to press a key at all.
        let enter = parse_key("Enter").expect("Enter");
        assert_eq!((enter.vk, enter.code.as_str()), (13, "Enter"));
        assert_eq!(enter.text.as_deref(), Some("\r"));
        assert_eq!(parse_key("return").unwrap(), enter, "an alias is the same key");

        // Tab must NOT carry text, or a contenteditable receives a tab as well
        // as moving focus.
        assert_eq!(parse_key("Tab").unwrap().text, None);

        // Modifiers: Alt 1, Ctrl 2, Meta 4, Shift 8.
        assert_eq!(parse_key("Escape").unwrap().modifiers, 0);
        assert_eq!(parse_key("ctrl+a").unwrap().modifiers, 2);
        assert_eq!(parse_key("Shift+Tab").unwrap().modifiers, 8);
        assert_eq!(parse_key("Cmd+Enter").unwrap().modifiers, 4);
        assert_eq!(parse_key("ctrl+shift+p").unwrap().modifiers, 2 | 8);

        // A shortcut is a command, not typing: carrying text would give the
        // page the letter as well as the command.
        assert_eq!(parse_key("ctrl+a").unwrap().text, None);
        assert_eq!(parse_key("a").unwrap().text.as_deref(), Some("a"));
        assert_eq!(parse_key("shift+a").unwrap().text.as_deref(), Some("A"));

        // Codes follow the physical-key naming the protocol expects.
        assert_eq!(parse_key("a").unwrap().code, "KeyA");
        assert_eq!(parse_key("7").unwrap().code, "Digit7");
        assert_eq!(parse_key("down").unwrap().code, "ArrowDown");
        assert_eq!(parse_key("pgdn").unwrap().vk, 34);

        // Punctuation: `ctrl++` is zoom-in, and the splitter above already
        // went to the trouble of keeping the literal '+' — it was then thrown
        // away by the alphanumeric-only check.
        let plus = parse_key("ctrl++").expect("ctrl++ is a key");
        assert_eq!(plus.modifiers, 2);
        assert_eq!(plus.key, "+");
        assert_eq!(plus.code, "Equal");
        assert_eq!(plus.vk, 187);
        assert_eq!(plus.text, None, "a shortcut types nothing");
        assert_eq!(parse_key("+").unwrap().text.as_deref(), Some("+"));
        assert_eq!(parse_key("ctrl+-").unwrap().code, "Minus");
        assert_eq!(parse_key("cmd+[").unwrap().code, "BracketLeft");

        // Refused rather than silently sent as something else.
        assert!(parse_key("").is_none());
        assert!(parse_key("F13").is_none(), "not in the table");
        assert!(parse_key("hyper+a").is_none(), "an unknown modifier is a typo");
    }

    use super::*;

    /// The model-supplied navigation target resolver: relative file paths
    /// resolve against the WORKSPACE (the agent's world), never the app
    /// process's cwd — the old rule turned `index.html` into
    /// `https://index.html` and looped the model on a DNS error.
    #[test]
    fn a_refused_local_address_points_at_the_page_file() {
        let ws = std::env::temp_dir().join(format!("chaty-refused-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&ws);
        std::fs::create_dir_all(ws.join("docs")).unwrap();
        std::fs::create_dir_all(ws.join("node_modules/x")).unwrap();
        std::fs::write(ws.join("docs/about.html"), "x").unwrap();
        std::fs::write(ws.join("index.html"), "x").unwrap();
        std::fs::write(ws.join("node_modules/x/demo.html"), "x").unwrap();
        let refused = "navigation failed: net::ERR_CONNECTION_REFUSED".to_string();
        let got = nothing_listening(refused.clone(), "http://localhost:8000/", Some(&ws));
        assert!(got.starts_with(&refused), "{got}");
        // The page there is, index first; a dependency's demo is not one.
        assert!(got.contains("index.html, docs/about.html"), "{got}");
        assert!(got.contains("\"url\": \"index.html\""), "{got}");
        assert!(!got.contains("demo.html"), "{got}");
        // A website that refuses, or another failure on a local address, is
        // reported as it is.
        assert_eq!(nothing_listening(refused.clone(), "https://example.com/", Some(&ws)), refused);
        let dns = "navigation failed: net::ERR_NAME_NOT_RESOLVED".to_string();
        assert_eq!(nothing_listening(dns.clone(), "http://127.0.0.1:3000/", Some(&ws)), dns);
        let _ = std::fs::remove_dir_all(&ws);
    }

    #[test]
    fn normalize_url_resolves_files_hosts_and_teaches() {
        let ws = std::env::temp_dir().join(format!("chaty-navtest-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&ws);
        std::fs::create_dir_all(ws.join("dist")).unwrap();
        std::fs::create_dir_all(ws.join("src")).unwrap();
        std::fs::write(ws.join("index.html"), "<p>hi</p>").unwrap();
        std::fs::write(ws.join("dist/app.html"), "<p>app</p>").unwrap();
        std::fs::write(ws.join("dist/dup.html"), "x").unwrap();
        std::fs::write(ws.join("src/dup.html"), "x").unwrap();
        std::fs::write(ws.join("my page.html"), "x").unwrap();
        let ws = ws.canonicalize().unwrap();
        let w = Some(ws.as_path());

        // Scheme'd URLs pass through untouched.
        for u in ["https://example.com/a?b=1", "http://x.dev", "about:blank", "data:text/html,hi"] {
            assert_eq!(normalize_url(u, w).unwrap(), u);
        }
        // Bare local dev hosts speak http, not an https guess that dies on TLS.
        assert_eq!(normalize_url("localhost:8000", w).unwrap(), "http://localhost:8000");
        assert_eq!(normalize_url("127.0.0.1:3000/app", w).unwrap(), "http://127.0.0.1:3000/app");
        assert_eq!(normalize_url("app.localhost:5173", w).unwrap(), "http://app.localhost:5173");
        // Websites keep working.
        assert_eq!(normalize_url("example.com", w).unwrap(), "https://example.com");
        // Workspace-relative resolution: bare name and subdir path.
        assert_eq!(normalize_url("index.html", w).unwrap(), file_url(&ws.join("index.html")));
        assert_eq!(normalize_url("dist/app.html", w).unwrap(), file_url(&ws.join("dist/app.html")));
        // Unique basename rescue: `app.html` lives only in dist/.
        assert_eq!(normalize_url("app.html", w).unwrap(), file_url(&ws.join("dist/app.html")));
        // Ambiguous basename → a disambiguation error, not a wrong guess.
        let e = normalize_url("dup.html", w).unwrap_err();
        assert!(e.contains("dup.html"), "err should name the file: {e}");
        // Missing file-looking target → plain-language error, not https://.
        let e = normalize_url("nope.html", w).unwrap_err();
        assert!(e.contains("nope.html") && e.contains(ws.display().to_string().as_str()), "{e}");
        // `../` cannot escape the workspace jail (parent exists but is outside).
        assert!(normalize_url("../outside-escape.html", w).is_err());
        // Spaces in resolved paths are escaped for the URL.
        let got = normalize_url("my page.html", w).unwrap();
        assert!(got.contains("my%20page.html"), "{got}");
        // No workspace: files-looking names still teach instead of guessing DNS.
        assert!(normalize_url("index.html", None).is_err());
        assert_eq!(normalize_url("example.com", None).unwrap(), "https://example.com");

        let _ = std::fs::remove_dir_all(&ws);
    }

    /// The orphan sweep must claim dirs whose creator pid is gone (and
    /// malformed debris), and must NEVER claim a live process's profile —
    /// the first design pass nearly killed a concurrently-running bench's
    /// browser.
    #[test]
    #[cfg(unix)]
    fn orphan_sweep_respects_live_creators() {
        let root = std::env::temp_dir().join(format!("chaty-sweeptest-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        // A dead creator: spawn+reap a child so the pid is real but gone.
        let dead = std::process::Command::new("true").spawn().map(|mut c| {
            let pid = c.id();
            let _ = c.wait();
            pid
        });
        let dead = dead.unwrap();
        let mine = std::process::id();
        std::fs::create_dir_all(root.join(format!("chaty-cdp-{dead}-111"))).unwrap();
        std::fs::create_dir_all(root.join(format!("chaty-cdp-{mine}-222"))).unwrap();
        std::fs::create_dir_all(root.join("chaty-cdp-garbage-333")).unwrap();
        std::fs::create_dir_all(root.join("unrelated-dir")).unwrap();
        let got: Vec<String> = orphan_cdp_dirs(&root)
            .into_iter()
            .map(|p| p.file_name().unwrap().to_string_lossy().to_string())
            .collect();
        assert!(got.contains(&format!("chaty-cdp-{dead}-111")), "dead creator must be swept: {got:?}");
        assert!(got.contains(&"chaty-cdp-garbage-333".to_string()), "malformed debris must be swept");
        assert!(!got.iter().any(|n| n.contains(&mine.to_string())), "live creator must be kept: {got:?}");
        assert!(!got.contains(&"unrelated-dir".to_string()), "non-chaty dirs are untouchable");
        std::fs::remove_dir_all(&root).ok();
    }

    /// Windows twin of the sweep test: pid_alive must see the current
    /// process via tasklist, treat a spawned-and-reaped cmd as gone, and the
    /// dir selection must obey it. Runs only on the Windows CI job — the dev
    /// Mac can't execute this path at all.
    #[test]
    #[cfg(windows)]
    fn orphan_sweep_respects_live_creators_windows() {
        let root = std::env::temp_dir().join(format!("chaty-sweeptest-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let dead = {
            let mut c = std::process::Command::new("cmd").args(["/C", "exit"]).spawn().unwrap();
            let pid = c.id();
            let _ = c.wait();
            pid
        };
        let mine = std::process::id();
        assert!(pid_alive(mine), "tasklist must see the current process");
        std::fs::create_dir_all(root.join(format!("chaty-cdp-{dead}-111"))).unwrap();
        std::fs::create_dir_all(root.join(format!("chaty-cdp-{mine}-222"))).unwrap();
        let got: Vec<String> = orphan_cdp_dirs(&root)
            .into_iter()
            .map(|p| p.file_name().unwrap().to_string_lossy().to_string())
            .collect();
        assert!(got.contains(&format!("chaty-cdp-{dead}-111")), "dead creator must be swept: {got:?}");
        assert!(!got.iter().any(|n| n.contains(&mine.to_string())), "live creator must be kept: {got:?}");
        std::fs::remove_dir_all(&root).ok();
    }

    /// Blank lazy sessions must not hand a "capture" of nothing back to a
    /// model that thinks it is taking a system screenshot.
    #[test]
    fn capture_requires_a_loaded_page() {
        assert!(!page_loaded(""));
        assert!(!page_loaded("about:blank"));
        assert!(page_loaded("http://localhost:5173/"));
        assert!(page_loaded("https://example.com"));
    }

    /// Discovery must agree with the file system: when any known browser is
    /// installed (incl. Windows per-user %LOCALAPPDATA% Chrome — the usual
    /// non-admin install this used to miss), chrome_path finds one.
    #[test]
    fn chrome_discovery_matches_filesystem() {
        #[cfg(target_os = "windows")]
        {
            let mut known: Vec<std::path::PathBuf> = [
                r"C:\Program Files\Google\Chrome\Application\chrome.exe",
                r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
                r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
                r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
            ]
            .iter()
            .map(std::path::PathBuf::from)
            .collect();
            if let Ok(local) = std::env::var("LOCALAPPDATA") {
                known.push(std::path::PathBuf::from(format!(
                    r"{local}\Google\Chrome\Application\chrome.exe"
                )));
            }
            if known.iter().any(|p| p.exists()) {
                let found = chrome_path();
                assert!(found.is_some(), "a browser exists on disk but chrome_path found none");
                assert!(found.unwrap().exists());
            }
        }
        // On any platform a returned path must actually exist.
        if let Some(p) = chrome_path() {
            assert!(p.exists());
        }
    }

    // A page alert() freezes the JS engine; the event-pump handler must
    // auto-dismiss it, unblock the in-flight eval, and surface the text in
    /// Console auto-attach must stay inside the developer's own world:
    /// dev servers and local files yes, other people's websites no.
    #[test]
    fn local_page_gate_matches_dev_origins_only() {
        for u in [
            "http://localhost:5173/",
            "http://localhost/app",
            "https://localhost:8443/x?q=1",
            "http://127.0.0.1:8000/index.html",
            "http://0.0.0.0:3000",
            "http://[::1]:9000/page",
            "http://app.localhost:3000/",
            "file:///Users/dev/site/index.html",
            "data:text/html,<h1>x</h1>",
            "about:blank",
        ] {
            assert!(BrowserSession::is_local_page_url(u), "{u} should be local");
        }
        for u in [
            "https://example.com/",
            "https://github.com/Fangyuan025/Chaty",
            "http://192.168.1.20:8080/",
            "https://localhost.evil.com/phish",
            "https://mylocalhost.com/",
            "",
            "chrome://settings",
        ] {
            assert!(!BrowserSession::is_local_page_url(u), "{u} should NOT be local");
        }
    }

    // Same contract over HTTP (the real dev-server flow, python http.server
    // with zero cache headers): edit the served file on disk → refresh must
    // show the new content. Proves ignoreCache reaches CDP and the reload is
    // a true hard refresh, not a cache read.
    // Run: cargo test -p chaty refresh_hard -- --ignored --nocapture
    // A selector reads the elements it matches. The 35B checking `.card-note`
    // got the whole page back every round: the selector was dropped.
    #[test]
    #[ignore]
    fn read_with_a_selector_reads_only_those_elements() {
        if chrome_path().is_none() {
            eprintln!("SKIP: no Chrome found");
            return;
        }
        let dir = std::env::temp_dir().join(format!("chaty-readsel-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let page = dir.join("index.html");
        std::fs::write(
            &page,
            "<title>s</title><body><h1>Fruit stand</h1><p class=\"card-note\">Ripe today</p>\
             <p class=\"card-note\" style=\"display:none\">Sold out</p><p>Other paragraph</p></body>",
        )
        .unwrap();
        navigate(&file_url(&page)).expect("navigate");
        let two = read_page(Some(".card-note".into())).expect("read");
        assert!(two.contains(" 2 "), "{two}");
        assert!(two.contains("Ripe today") && two.contains("class=\"card-note\""), "{two}");
        assert!(!two.contains("Other paragraph"), "only the matches, not the page: {two}");
        let none = read_page(Some("p.margin-note".into())).expect("read none");
        assert!(none.contains("p.margin-note") && !none.contains("Ripe today"), "{none}");
        assert!(read_page(Some("p[".into())).is_err(), "a broken selector must say so");
        let whole = read_page(None).expect("whole page");
        assert!(whole.contains("Other paragraph"), "{whole}");
        shutdown();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    #[ignore]
    fn refresh_hard_reloads_over_http() {
        if chrome_path().is_none() {
            eprintln!("SKIP: no Chrome found");
            return;
        }
        let dir = std::env::temp_dir().join(format!("chaty-httprefresh-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("index.html"), "<title>h</title><body><h1>HTTP-VER-ONE-55</h1></body>").unwrap();
        let mut srv = std::process::Command::new("python3")
            .args(["-m", "http.server", "29513", "--directory"])
            .arg(&dir)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .expect("spawn http.server");
        std::thread::sleep(Duration::from_millis(1200));
        let nav = navigate("http://127.0.0.1:29513/").expect("navigate");
        assert!(nav.contains("HTTP-VER-ONE-55"), "{nav}");
        std::fs::write(dir.join("index.html"), "<title>h</title><body><h1>HTTP-VER-TWO-66</h1></body>").unwrap();
        let re = refresh().expect("refresh");
        let _ = srv.kill();
        let _ = srv.wait();
        assert!(re.contains("HTTP-VER-TWO-66"), "hard refresh must fetch the new file: {re}");
        assert!(!re.contains("HTTP-VER-ONE-55"), "stale content must be gone: {re}");
        shutdown();
        let _ = std::fs::remove_dir_all(&dir);
    }

    // The exact walkthrough failure: edit a local file, "refresh" by
    // re-screenshotting → stale render. browser_refresh must show the NEW
    // content. Real Chrome; ignored by default.
    // Run: cargo test -p chaty refresh_shows -- --ignored --nocapture
    #[test]
    #[ignore]
    fn refresh_shows_edited_local_file() {
        if chrome_path().is_none() {
            eprintln!("SKIP: no Chrome found");
            return;
        }
        let dir = std::env::temp_dir().join(format!("chaty-refresh-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("page.html");
        std::fs::write(&f, "<title>r</title><body><h1>VERSION-ONE-77</h1></body>").unwrap();
        let url = format!("file://{}", f.display());
        let nav = navigate(&url).expect("navigate");
        assert!(nav.contains("VERSION-ONE-77"), "{nav}");
        // Edit on disk — the loaded DOM is now stale.
        std::fs::write(&f, "<title>r</title><body><h1>VERSION-TWO-88</h1></body>").unwrap();
        let re = refresh().expect("refresh");
        assert!(re.contains("VERSION-TWO-88"), "refresh must show the new content: {re}");
        assert!(!re.contains("VERSION-ONE-77"), "stale content must be gone: {re}");
        shutdown();
        let _ = std::fs::remove_dir_all(&dir);
    }

    // Interaction results must auto-attach NEW error-class console lines
    // (the model kept shipping broken pages because it never asked), exactly
    // once each — and info-level lines must stay out of the way but remain
    // available to an explicit browser_console. Real Chrome; ignored by
    // default. Run: cargo test -p chaty console_autoattach -- --ignored --nocapture
    #[test]
    #[ignore]
    fn console_autoattach_errors_ride_interactions_once() {
        if chrome_path().is_none() {
            eprintln!("SKIP: no Chrome found");
            return;
        }
        // Page whose script throws at load AND logs an info line.
        // Markers are CONCATENATED in the page script so the URL echo in the
        // navigate result can never contain them verbatim.
        let broken = "data:text/html,<title>boom</title><body>x</body><script>console.log('fyi'+'-note-77');throw new Error('boot'+'-crash-77')</script>";
        let nav = navigate(broken).expect("navigate");
        assert!(
            nav.contains("[console]") && nav.contains("boot-crash-77"),
            "load-time exception must ride the navigate result: {nav}"
        );
        assert!(!nav.contains("fyi-note-77"), "info lines must NOT auto-attach: {nav}");

        // A follow-up interaction on a now-quiet page: no repeat of old errors.
        let out = eval("1+1").expect("eval");
        assert!(
            !out.contains("boot-crash-77"),
            "already-surfaced errors must not repeat: {out}"
        );

        // A fresh error caused BY the interaction rides ITS result.
        let out = eval("console.error('click'+'-broke-77'); 7").expect("eval2");
        assert!(
            out.contains("[console]") && out.contains("click-broke-77"),
            "new error must ride the interaction that caused it: {out}"
        );

        // A dialog caused by the interaction rides along labeled as a DIALOG,
        // not an error (expected page behavior, e.g. alert on button click).
        let out = eval("alert('ding'+'-77'); 1").expect("eval3");
        assert!(out.contains("[console]") && out.contains("[dialog]"), "{out}");
        assert!(
            out.contains("非报错") || out.contains("not an error"),
            "dialog-only attach must be labeled as a dialog: {out}"
        );
        assert!(
            !out.contains("新增的报错") && !out.contains("page errors since"),
            "dialog-only attach must NOT be labeled as errors: {out}"
        );

        // The explicit console view still holds the full history (incl. info).
        let full = console().unwrap_or_default();
        assert!(
            full.contains("fyi-note-77") && full.contains("boot-crash-77"),
            "browser_console must keep the full buffer: {full}"
        );
        // And looking twice still shows it. Reading used to EMPTY the buffer,
        // so a model that checked the console a second time — which is what
        // debugging a page looks like — was told it was empty while Chrome went
        // on showing the error.
        let again = console().unwrap_or_default();
        assert!(
            again.contains("boot-crash-77"),
            "a second look must not come back empty: {again}"
        );
        shutdown();
    }

    // A reload is a new document with a new console. A coding session fixed
    // a page, refreshed three times and read the same SyntaxError back from
    // browser_console each time — from a page that no longer threw it.
    // Real Chrome + python http.server; ignored by default.
    // Run: cargo test -p chaty console_resets -- --ignored --nocapture
    #[test]
    #[ignore]
    fn console_resets_on_reload() {
        if chrome_path().is_none() {
            eprintln!("SKIP: no Chrome found");
            return;
        }
        let dir = std::env::temp_dir().join(format!("chaty-conreset-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("index.html"),
            "<title>c</title><body>x</body><script>throw new Error('old'+'-bug-91')</script>",
        )
        .unwrap();
        // Killed on drop, so a failing assert can't leave the server holding
        // the port — the next run would silently serve the old directory.
        struct Server(std::process::Child);
        impl Drop for Server {
            fn drop(&mut self) {
                let _ = self.0.kill();
                let _ = self.0.wait();
            }
        }
        let _srv = Server(
            std::process::Command::new("python3")
                .args(["-m", "http.server", "29515", "--directory"])
                .arg(&dir)
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .expect("spawn http.server"),
        );
        std::thread::sleep(Duration::from_millis(1200));
        let nav = navigate("http://127.0.0.1:29515/").expect("navigate");
        assert!(nav.contains("old-bug-91"), "the broken page's error rides the navigate: {nav}");
        // The fix lands on disk; the page now logs a line of its own instead.
        std::fs::write(
            dir.join("index.html"),
            "<title>c</title><body>x</body><script>console.log('fixed'+'-ok-92')</script>",
        )
        .unwrap();
        let re = refresh().expect("refresh");
        let full = console().unwrap_or_default();
        assert!(!re.contains("old-bug-91"), "{re}");
        assert!(
            !full.contains("old-bug-91"),
            "the reloaded page's console must not carry the old page's error: {full}"
        );
        assert!(full.contains("fixed-ok-92"), "the new document's own lines are there: {full}");
        shutdown();
        let _ = std::fs::remove_dir_all(&dir);
    }

    // Opening another page is a new document too: browser_navigate must not
    // hand the next page the last one's errors. Real Chrome; ignored.
    // Run: cargo test -p chaty console_resets_on_navigate -- --ignored --nocapture
    #[test]
    #[ignore]
    fn console_resets_on_navigate() {
        if chrome_path().is_none() {
            eprintln!("SKIP: no Chrome found");
            return;
        }
        let broken = "data:text/html,<title>a</title><body>a</body><script>throw new Error('nav'+'-old-94')</script>";
        let nav = navigate(broken).expect("navigate a");
        assert!(nav.contains("nav-old-94"), "{nav}");
        let clean = navigate("data:text/html,<title>b</title><body>b</body>").expect("navigate b");
        let full = console().unwrap_or_default();
        assert!(!clean.contains("nav-old-94"), "{clean}");
        assert!(
            !full.contains("nav-old-94"),
            "the new page's console must not carry the previous page's error: {full}"
        );
        shutdown();
    }

    #[test]
    fn a_made_up_selector_still_says_its_words() {
        let w = |s: &str| words_in_selector(s);
        for s in ["text:专注时长", "text=专注时长", "input[placeholder=\"专注时长\"]", "label:has-text('专注时长')", "专注时长", "input[aria-label=专注时长]"] {
            assert_eq!(w(s).as_deref(), Some("专注时长"), "{s}");
        }
        assert_eq!(w("button:contains(Save as)").as_deref(), Some("Save as"));
        assert_eq!(w("Save as").as_deref(), Some("Save as"));
        for s in ["#go", ".card > button", "button", "input[type=\"number\"]:nth-of-type(2)", "", "div.a span"] {
            assert_eq!(w(s), None, "{s}");
        }
    }

    // Run: cargo test -p chaty a_field_goes_by -- --ignored --nocapture
    #[test]
    #[ignore]
    fn a_field_goes_by_the_words_beside_it() {
        if chrome_path().is_none() {
            eprintln!("SKIP: no Chrome found");
            return;
        }
        let page = r#"<!doctype html><meta charset=utf-8><title>t</title><style>.row{display:flex;gap:20px}.col{width:200px}</style>
<h2>设置</h2>
<div class=row><div class=col><label>工作时长 (分钟)</label><br><input type=number value=25 id=work-min></div>
<div class=col><label>休息时长 (分钟)</label><input type=number value=5 id=rest></div></div>
<p><label for=mail>Email address:</label> <input id=mail name=user_email></p>
<p>City <select><option>Oslo<option>Lima</select></p>
<p><input type=checkbox> Send me news</p>
<table><tr><td>First</td><td>Second</td></tr><tr><td><input class=a></td><td><input class=b></td></tr></table>
<p style="margin-top:90px"><input placeholder="Search"></p>
<div style="margin-top:120px"><input class=lone></div>"#;
        let dir = std::env::temp_dir().join(format!("chaty-field-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("p.html");
        std::fs::write(&file, page).unwrap();
        let nav = navigate(&format!("file://{}", file.display())).expect("navigate");
        for want in ["工作时长 (分钟) = \"25\"", "休息时长 (分钟) = \"5\"", "]: Email address", ": City = \"Oslo\"", "[checkbox]: Send me news", "]: First", "]: Second", "]: Search"] {
            assert!(nav.contains(want), "missing {want}: {nav}");
        }
        assert!(!nav.contains("Send me news = "), "{nav}");
        let val = |sel: &str| eval(&format!("document.querySelector('{sel}').value")).unwrap_or_default();
        for (label, text, sel) in [
            ("工作时长输入框", "45", "#work-min"),
            ("工作时长 (分钟)", "46", "#work-min"),
            ("input#work-min", "47", "#work-min"),
            ("工作时长（分钟）", "48", "#work-min"),
            ("工作时长(分钟)输入框", "49", "#work-min"),
            ("input[placeholder=\"工作时长(分钟)\"]", "50", "#work-min"),
            ("the email field", "a@example.invalid", "#mail"),
            ("City", "Lima", "select"),
            ("Second", "two", ".b"),
            ("First", "one", ".a"),
            ("search", "tide", "[placeholder]"),
        ] {
            type_text(None, Some(label.into()), text.into()).unwrap_or_else(|e| panic!("{label}: {e}"));
            assert!(val(sel).contains(text), "{label} went elsewhere: {}", val(sel));
        }
        // A selector of the model's own making, by the words in it.
        for (sel, text) in [("text:休息时长", "11"), ("input[placeholder=\"休息时长\"]", "12"), ("input[type=\"number\"]:nth-of-type(2)", "13")] {
            let r = type_text(Some(sel.into()), Some("休息时长".into()).filter(|_| sel.contains("nth")), text.into());
            r.unwrap_or_else(|e| panic!("{sel}: {e}"));
            assert!(val("#rest").contains(text), "{sel} went elsewhere: {}", val("#rest"));
        }
        let lost = type_text(Some("input[type=\"number\"]:nth-of-type(2)".into()), None, "14".into()).unwrap_err();
        assert!(lost.contains("label") && lost.contains("休息时长"), "{lost}");
        // What a control is, after the words on it.
        eval("(function(){var b=document.createElement('button');b.textContent='开始';b.onclick=function(){window.__went=(window.__went||0)+1};document.body.prepend(b);return 1})()").unwrap();
        for name in ["开始按钮", "「开始」按钮", "the 开始 button"] {
            click(None, Some(name.into())).unwrap_or_else(|e| panic!("{name}: {e}"));
        }
        click(Some("button:has-text(\"开始\")".into()), None).expect("by the words in a selector");
        assert_eq!(eval("window.__went").unwrap_or_default(), "4");
        eval("(function(){var b=document.createElement('button');b.textContent='▶ 下一段(25分钟)';b.onclick=function(){window.__next=1};document.body.prepend(b);return 1})()").unwrap();
        click(None, Some("下一段 （25 分钟）".into())).expect("the same words, spaced otherwise");
        assert_eq!(eval("window.__next").unwrap_or_default(), "1");
        // A button nothing is bound to says so; one that something hears does not.
        eval("(function(){var a=document.createElement('button');a.type='button';a.textContent='Add it';document.body.prepend(a);var d=document.createElement('div');d.innerHTML='<button type=button>Kept <b>here</b></button>';d.onclick=function(){};document.body.prepend(d);return 1})()").unwrap();
        let dead = click(None, Some("Add it".into())).expect("clicked all the same");
        assert!(dead.contains("click handler") || dead.contains("绑定点击事件"), "{dead}");
        for name in ["Kept here", "开始"] {
            let live = click(None, Some(name.into())).expect(name);
            assert!(!live.contains("click handler") && !live.contains("绑定点击事件"), "{live}");
        }
        // Words in no control are clicked too: what hears it works, and a
        // heading is said to hear nothing.
        eval("(function(){var d=document.createElement('div');d.textContent='⚙ 打开面板';d.addEventListener('click',function(){window.__open=1});document.body.prepend(d);var h=document.createElement('h3');h.textContent='⚙ 面板说明';document.body.prepend(h);return 1})()").unwrap();
        let gear = click(None, Some("⚙️ 打开面板".into())).expect("a div that hears a click");
        assert_eq!(eval("window.__open").unwrap_or_default(), "1");
        assert!(!gear.contains("click handler") && !gear.contains("绑定点击事件"), "{gear}");
        let head = click(None, Some("面板说明".into())).expect("a heading");
        assert!(head.contains("click handler") || head.contains("绑定点击事件"), "{head}");
        assert!(click(None, Some("没有这几个字".into())).is_err());
        // Clicked by its name, a field takes what is typed next, once.
        click(None, Some("休息时长 (分钟)".into())).expect("click a field by its words");
        let said = type_text(None, None, "8".into()).expect("into the field just clicked");
        assert!(val("#rest").contains('8') && said.contains("休息时长"), "{said}");
        let which = type_text(None, None, "9".into()).unwrap_err();
        assert!(which.contains("label") && which.contains("工作时长 (分钟)"), "{which}");
        assert!(val("#rest").contains('8'), "typed over it");
        let pick = click(None, Some("City".into())).unwrap_err();
        assert!(pick.contains("label \"City\"") || pick.contains("label 填 \"City\""), "{pick}");
        let miss = type_text(None, Some("添加任务输入框".into()), "x".into()).unwrap_err();
        assert!(miss.contains("工作时长 (分钟)"), "{miss}");
        shutdown();
        std::fs::remove_dir_all(&dir).ok();
    }

    // A chatty page: 450 log lines, then the error. Newest wins — the buffer
    // used to stop at 200 lines and drop everything after, the error included.
    // Real Chrome; ignored by default.
    // Run: cargo test -p chaty console_keeps -- --ignored --nocapture
    #[test]
    #[ignore]
    fn console_keeps_the_newest_lines() {
        if chrome_path().is_none() {
            eprintln!("SKIP: no Chrome found");
            return;
        }
        let page = "data:text/html,<title>n</title><body>x</body><script>for(let i=0;i<450;i++)console.log('line'+i);console.error('late'+'-err-93')</script>";
        let nav = navigate(page).expect("navigate");
        assert!(nav.contains("late-err-93"), "the newest error must ride the result: {nav}");
        let full = console().unwrap_or_default();
        assert!(full.contains("late-err-93"), "{full}");
        shutdown();
    }

    // the console. Run: cargo test -p chaty dialog_ -- --ignored --nocapture
    #[test]
    #[ignore]
    fn dialog_auto_dismiss_unblocks_eval() {
        if chrome_path().is_none() {
            eprintln!("SKIP: no Chrome found");
            return;
        }
        let nav = navigate("data:text/html,<title>dlg</title><body>hi</body>").expect("navigate");
        assert!(nav.contains("dlg"), "{nav}");
        // Without the handler this call times out at 30s — alert() blocks the
        // engine and Runtime.evaluate never returns.
        let t0 = std::time::Instant::now();
        let out = eval("alert('boom-dialog'); 40+2").expect("eval must not wedge");
        assert!(out.contains("42"), "eval result after alert: {out}");
        assert!(t0.elapsed() < Duration::from_secs(10), "eval unblocked late: {:?}", t0.elapsed());
        let console = console().unwrap_or_default();
        assert!(console.contains("[dialog] alert: boom-dialog"), "console: {console}");
        shutdown();
    }

    /// A browser left open on our profile gets adopted, not fought with.
    ///
    /// The regression: force-quitting the app (or reloading it in dev) leaves
    /// its browser window up, still holding the profile. Chrome will not start
    /// a second browser on one profile — the new process hands its command
    /// line to the one already running and exits — so the launcher waited out
    /// its deadline and every browser tool failed with "Chrome did not become
    /// ready in time", for good, until the user found the stray window and
    /// closed it themselves.
    #[test]
    #[ignore]
    fn a_browser_left_open_on_our_profile_is_adopted() {
        let Some(exe) = chrome_path() else {
            eprintln!("SKIP: no Chrome found");
            return;
        };
        let dir = std::env::temp_dir().join(format!("chaty-adopt-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("profile dir");
        set_headless(true);
        set_profile_dir(dir.clone());

        // The window the last run left behind.
        let mut stray = std::process::Command::new(&exe)
            .arg("--headless=new")
            .arg("--remote-debugging-port=0")
            .arg(format!("--user-data-dir={}", dir.display()))
            .arg("--no-first-run")
            .arg("--no-default-browser-check")
            .arg("about:blank")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .expect("stray chrome");
        let port_file = dir.join("DevToolsActivePort");
        let deadline = Instant::now() + Duration::from_secs(15);
        while !port_file.exists() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(60));
        }
        assert!(port_file.exists(), "the stray browser never came up");

        let out = navigate("data:text/html,<title>adopt</title><body><button>ADOPTED</button></body>");
        shutdown();
        let _ = stray.kill();
        let _ = stray.wait();
        let _ = std::fs::remove_dir_all(&dir);

        let page = out.expect("navigating with a browser already on the profile");
        assert!(page.contains("ADOPTED"), "adopted browser did not load the page: {page}");
    }

    /// ...and if the endpoint record is gone, the stray browser is cleared.
    ///
    /// Chrome deletes that record when it exits cleanly, and an older build of
    /// this app deleted it on the way to a launch that could never succeed —
    /// so "a browser is holding the profile" and "there is nothing to adopt"
    /// happen together, which is precisely the state that used to be
    /// unrecoverable without the user hunting down a window.
    #[test]
    #[ignore]
    fn a_stray_browser_with_no_endpoint_record_is_cleared() {
        let Some(exe) = chrome_path() else {
            eprintln!("SKIP: no Chrome found");
            return;
        };
        let dir = std::env::temp_dir().join(format!("chaty-stray-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("profile dir");
        set_headless(true);
        set_profile_dir(dir.clone());

        let mut stray = std::process::Command::new(&exe)
            .arg("--headless=new")
            .arg("--remote-debugging-port=0")
            .arg(format!("--user-data-dir={}", dir.display()))
            .arg("--no-first-run")
            .arg("--no-default-browser-check")
            .arg("about:blank")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .expect("stray chrome");
        let port_file = dir.join("DevToolsActivePort");
        let deadline = Instant::now() + Duration::from_secs(15);
        while !port_file.exists() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(60));
        }
        assert!(port_file.exists(), "the stray browser never came up");
        // The record an older build would already have thrown away.
        std::fs::remove_file(&port_file).expect("remove endpoint record");

        let out = navigate("data:text/html,<title>stray</title><body><button>RECOVERED</button></body>");
        shutdown();
        let _ = stray.kill();
        let _ = stray.wait();
        let _ = std::fs::remove_dir_all(&dir);

        let page = out.expect("navigating with an unreachable browser holding the profile");
        assert!(page.contains("RECOVERED"), "did not recover the profile: {page}");
    }

    /// Clicking by the words a person can actually read.
    ///
    /// The regression: a choice in a list wears a badge the page adds — "1",
    /// "2)", "3." — so its element text is "2 jolie" while the page reads
    /// "jolie". Asking for "jolie" fell through to a substring match, and the
    /// PANEL wrapping all the choices contains that substring too. The panel
    /// won, the click landed on it, and the tool reported success while
    /// nothing at all was selected — the agent then tried every option in turn
    /// and never got anywhere.
    #[test]
    #[ignore]
    fn a_choice_is_clickable_by_the_words_on_screen() {
        if chrome_path().is_none() {
            eprintln!("SKIP: no Chrome found");
            return;
        }
        // The prompt sits above the choices, as it does on a real quiz, so the
        // wrapper's midpoint is empty space — a click there selects nothing at
        // all, which is what the failure looked like.
        let html = "<!doctype html><title>choices</title><body style='margin:0'>\
            <div id='panel' tabindex='0' style='cursor:pointer'\
                 onclick='window.picked=window.picked||\"PANEL\"'>\
              <p style='height:420px;margin:0'>Fill in the blank</p>\
              <div role='radio' aria-checked='false' style='height:44px'\
                   onclick='window.picked=\"one\"'><span>1</span> <span>mechante</span></div>\
              <div role='radio' aria-checked='false' style='height:44px'\
                   onclick='window.picked=\"two\"'><span>2</span> <span>jolie</span></div>\
              <div role='radio' aria-checked='false' style='height:44px'\
                   onclick='window.picked=\"three\"'><span>3</span> <span>tante</span></div>\
            </div></body>";
        let url = format!("data:text/html,{}", html.replace('#', "%23"));

        // The words as they appear on screen, with no badge.
        navigate(&url).expect("navigate");
        click(None, Some("jolie".into())).expect("click by the visible word");
        let picked = eval("String(window.picked)").unwrap_or_default();
        assert!(picked.contains("two"), "clicked \"jolie\" and got {picked}");

        // And the badge spelled out, which is how the element list shows it.
        navigate(&url).expect("navigate");
        click(None, Some("3 tante".into())).expect("click by the listed label");
        let picked = eval("String(window.picked)").unwrap_or_default();
        assert!(picked.contains("three"), "clicked \"3 tante\" and got {picked}");
        shutdown();
    }

    /// Browsing has to survive `browser_close`.
    ///
    /// The regression: the closed browser's actor cleared the cached handle as
    /// it exited — but by then the NEXT browser had already been launched and
    /// cached, so the newcomer's handle was wiped instead. Nothing looked
    /// broken (the sender still worked), yet every call after that built a
    /// fresh window, ran one command in it, and lost it. Navigation reported
    /// success while every read came back blank, because the read ran in a
    /// window that had never been navigated anywhere.
    #[test]
    #[ignore]
    fn browsing_survives_a_close() {
        if chrome_path().is_none() {
            eprintln!("SKIP: no Chrome found");
            return;
        }
        let url = "data:text/html,<title>after-close</title><body><button>HELLO</button></body>";
        for round in 1..=3 {
            navigate(url).expect("navigate");
            let page = read_page(None).unwrap_or_default();
            assert!(
                page.contains("HELLO"),
                "round {round}: the page read back blank after a close — {page}"
            );
            shutdown();
        }
    }

    /// A click must reach the element it names, or say it did not.
    ///
    /// The regression: the coordinate is measured, and by the time the event
    /// is dispatched something else owns that spot — a cookie banner, a modal,
    /// a panel that finished animating in. The event lands on the intruder,
    /// and the tool reported success, so the agent had no way to know it had
    /// clicked something else entirely and went on clicking forever.
    #[test]
    #[ignore]
    fn click_lands_on_the_named_element_or_admits_it_did_not() {
        if chrome_path().is_none() {
            eprintln!("SKIP: no Chrome found");
            return;
        }
        // TARGET is real, visible and correctly labelled — and completely
        // covered by a banner, exactly as a consent overlay covers a page.
        let html = "<!doctype html><title>covered</title><body style='margin:0;height:900px'>\
            <button id='t' style='position:absolute;top:100px;left:0;width:300px;height:60px'\
                 onclick='window.hit=1'>TARGET</button>\
            <div id='cover' style='position:fixed;inset:0;background:rgba(0,0,0,.4);z-index:9'\
                 onclick='window.cover=(window.cover||0)+1'>consent</div>\
            </body>";
        let url = format!("data:text/html,{}", html.replace('#', "%23"));
        navigate(&url).expect("navigate");
        let outcome = click(None, Some("TARGET".into()));
        let hit = eval("String(window.hit||0)").unwrap_or_default();
        let cover = eval("String(window.cover||0)").unwrap_or_default();
        // Missing is allowed — the banner really is in the way. Claiming the
        // miss worked is not.
        if outcome.is_ok() {
            panic!("reported success while the banner took the click (target fired: {hit}, banner: {cover})");
        }
        // And the failure has to be useful: it names what is in the way.
        let msg = outcome.unwrap_err();
        assert!(
            msg.contains("TARGET"),
            "the error should name the target the agent asked for: {msg}"
        );
        shutdown();
    }

    // Full CDP round-trip against the real Chrome. Ignored by default (needs a
    // browser). Run: cargo test -p chaty browser_cdp -- --ignored --nocapture
    #[test]
    #[ignore]
    fn browser_cdp_end_to_end() {
        if chrome_path().is_none() {
            eprintln!("SKIP: no Chrome found");
            return;
        }
        let html = "<!doctype html><html><head><title>Chaty Test</title></head>\
            <body style='background:#0a7'><h1 id='h'>Hello Chaty</h1>\
            <button id='b' onclick=\"document.getElementById('h').textContent='Clicked'\">Go</button>\
            <button id='md'>Save</button><button id='md2'>Save All</button>\
            <script>console.error('boom-42');console.log('ok-hi');\
            document.getElementById('md').addEventListener('mousedown',function(){document.getElementById('h').dataset.md='exact';});\
            document.getElementById('md2').addEventListener('mousedown',function(){document.getElementById('h').dataset.md='all';});</script></body></html>";
        let path = std::env::temp_dir().join(format!("chaty-browser-test-{}.html", std::process::id()));
        std::fs::write(&path, html).unwrap();
        let url = format!("file://{}", path.display());

        let nav = navigate(&url).expect("navigate");
        eprintln!("nav: {nav}");
        assert!(nav.contains("Chaty Test"), "title should appear: {nav}");

        let title = eval("document.title").expect("eval");
        assert_eq!(title, "Chaty Test");

        let shot = screenshot().expect("screenshot");
        assert!(shot.len() > 1000 && &shot[1..4] == b"PNG", "expected a PNG, got {} bytes", shot.len());

        let con = console().expect("console");
        eprintln!("console: {con}");
        assert!(con.contains("boom-42"), "console.error should be captured: {con}");

        let clicked = click(Some("#b".into()), None).expect("click");
        eprintln!("{clicked}");
        let h = eval("document.getElementById('h').textContent").expect("eval2");
        assert_eq!(h, "Clicked", "click handler should have run");

        let typed = type_text(Some("#h".into()), None, "ignored".into());
        assert!(typed.is_ok());
        // click by visible text (the robust path)
        let by_text = click(None, Some("Go".into()));
        assert!(by_text.is_ok(), "click-by-text should work: {by_text:?}");
        // REAL mouse events: a mousedown-only listener (React-style widgets)
        // must fire — a synthetic el.click() never triggered these. And exact
        // text ("Save") must win over a substring container ("Save All").
        click(None, Some("Save".into())).expect("click Save");
        let md = eval("document.getElementById('h').dataset.md||''").expect("md");
        assert_eq!(md.trim_matches('"'), "exact", "real mousedown should fire on the EXACT 'Save' button");
        click(None, Some("Save All".into())).expect("click Save All");
        let md2 = eval("document.getElementById('h').dataset.md||''").expect("md2");
        assert_eq!(md2.trim_matches('"'), "all", "exact match 'Save All' should hit the second button");
        // a statement-body eval with `return` must not error
        let ev = eval("const x = 40 + 2; return x").expect("eval stmt");
        assert_eq!(ev.trim_matches('"'), "42");
        // rich read = visible TEXT + interactive elements. The dynamic rule
        // case: JS injects new text; a plain read must surface it (no screenshot
        // needed). Also verifies input VALUES show up in the digest.
        eval("var d=document.createElement('p');d.textContent='RULE: your password must include a month';document.body.appendChild(d);").expect("inject");
        eval("var i=document.createElement('input');i.id='pw';i.placeholder='password';document.body.appendChild(i);i.value='hunter2';").expect("inject input");
        let dig = read_page(None).expect("digest");
        assert!(dig.contains("Go"), "digest should list the button: {dig}");
        assert!(dig.contains("must include a month"), "rich read must surface dynamically-injected TEXT (the vision substitute): {dig}");
        assert!(dig.contains("hunter2"), "rich read must show the current input VALUE: {dig}");
        // typing returns the fresh visible text so the model reads changes.
        let typed = type_text(Some("#pw".into()), None, "December1".into()).expect("type");
        assert!(typed.contains("December1"), "type result should echo the new page state incl. the value: {typed}");

        // BATCH: fill a whole form + click a sequence of buttons in ONE call each.
        eval("document.body.innerHTML='<input id=n placeholder=name><input id=e placeholder=email><textarea id=m placeholder=message></textarea><button id=b1>Step1</button><button id=b2>Step2</button><p id=log></p>';var l=document.getElementById('log');document.getElementById('b1').onclick=function(){l.textContent+='1';};document.getElementById('b2').onclick=function(){l.textContent+='2';};").expect("build form");
        let ts = type_seq(vec![
            (Some("#n".into()), None, "Alice".into()),
            (Some("#e".into()), None, "a@b.com".into()),
            (Some("#m".into()), None, "hello world".into()),
        ]).expect("type_seq");
        assert!(ts.contains("3 个字段"), "type_seq should report 3 filled: {ts}");
        assert_eq!(eval("document.getElementById('n').value").unwrap().trim_matches('"'), "Alice");
        assert_eq!(eval("document.getElementById('e').value").unwrap().trim_matches('"'), "a@b.com");
        assert_eq!(eval("document.getElementById('m').value").unwrap().trim_matches('"'), "hello world");
        let cs = click_seq(vec![
            (None, Some("Step1".into())),
            (None, Some("Step2".into())),
        ]).expect("click_seq");
        assert!(cs.contains("2 处"), "click_seq should report 2 clicks: {cs}");
        assert_eq!(eval("document.getElementById('log').textContent").unwrap().trim_matches('"'), "12", "both buttons clicked in order");

        // Ambiguous text: a nav "Login" LINK and a form submit "Login" button.
        // Clicking "Login" must fire the FORM (submit control wins over link),
        // not follow the same-named link — the real quotes.toscrape login bug.
        eval("document.body.innerHTML='<a href=\"/login\">Login</a><form onsubmit=\"event.preventDefault();document.body.dataset.submitted=1;return false;\"><input name=u><input type=submit value=Login></form>';").expect("build login");
        click(None, Some("Login".into())).expect("click Login");
        assert_eq!(eval("document.body.dataset.submitted||'0'").unwrap().trim_matches('"'), "1", "click 'Login' must submit the form, not follow the nav link of the same text");

        // <select> dropdown: browser_type selects the option by visible text.
        eval("document.body.innerHTML='<select id=sel><option value=\"\">--</option><option value=\"e\">Albert Einstein</option><option value=\"m\">Marilyn Monroe</option></select>';").expect("build select");
        let seld = type_text(Some("#sel".into()), None, "Marilyn Monroe".into()).expect("select by text");
        // The result string is bilingual and language-state dependent —
        // assert the act, not one language's phrasing.
        assert!(seld.contains("typed") || seld.contains("已输入"), "select result: {seld}");
        assert_eq!(eval("document.getElementById('sel').value").unwrap().trim_matches('"'), "m", "select set to the matching option");
        // A non-existent option returns the option list, not a silent no-op.
        let miss = type_text(Some("#sel".into()), None, "Nobody".into());
        assert!(miss.is_err() && format!("{miss:?}").contains("没有匹配"), "missing option should error with the list: {miss:?}");

        // lazy-load: a page that injects a marker only after scrolling near the
        // bottom. viewport snapshot at top must NOT see it; scroll + snapshot must.
        let lazy = "<!doctype html><title>Lazy</title>            <body style='margin:0'><div style='height:3000px'>top</div>            <div id='late'></div>            <script>addEventListener('scroll',function(){if(window.scrollY>1500){document.getElementById('late').textContent='LAZY-LOADED-CONTENT';}})</script></body>";
        let lp = std::env::temp_dir().join(format!("chaty-lazy-{}.html", std::process::id()));
        std::fs::write(&lp, lazy).unwrap();
        navigate(&format!("file://{}", lp.display())).expect("nav lazy");
        assert!(eval("document.getElementById('late').textContent").unwrap().trim_matches('"').is_empty(), "marker absent before scroll");
        let _sc = scroll_page(Some("bottom".into()), None).expect("scroll");
        let marker = eval("document.getElementById('late').textContent").unwrap();
        assert!(marker.contains("LAZY-LOADED-CONTENT"), "scroll should trigger lazy content, got {marker:?}");
        // KNOWN IN-TEST FLAKE (audited 2026-08-08): at THIS point in the
        // accumulated session (≈15 DOM-heavy sections deep), Chrome 150's
        // captureScreenshot can wedge past the CDP read timeout. The real
        // product path is healthy — the identical nav→scroll→snapshot
        // sequence (including an http→file cross-process hop) captures in
        // <100ms through chaty-headless, verified twice during the audit.
        // Anti-throttling launch flags + focus emulation were added as
        // standard hardening; if this expect ever fires, suspect the test's
        // own session accumulation before suspecting the capture path.
        let snap = snapshot().expect("snapshot");
        assert!(snap.len() > 1000 && &snap[1..4] == b"PNG");
        let _ = std::fs::remove_file(&lp);

        // ---- edge cases ----
        // click nonexistent text → an error (with the digest), not a panic.
        assert!(click(None, Some("This Text Does Not Exist Anywhere".into())).is_err());
        // type into a nonexistent field → error, not panic.
        assert!(type_text(None, Some("no_such_field".into()), "x".into()).is_err());
        // scroll on a short page is harmless.
        assert!(scroll_page(Some("bottom".into()), None).is_ok());
        // navigate to a nonexistent local file → Chrome loads an error page but
        // the tool must not hang/panic.
        let _ = navigate("file:///no/such/file/anywhere.html");

        // ---- auto-recovery: simulate the user closing the browser ----
        crate::browser::kill_now(); // kill the tracked Chrome out-of-band
        std::thread::sleep(Duration::from_millis(400));
        // the next command must relaunch a fresh browser and succeed.
        let recovered = navigate(&url).expect("should auto-recover after the browser is killed");
        assert!(recovered.contains("Chaty Test"), "recovered nav should load: {recovered}");

        // ---- browser_close, then reuse ----
        shutdown();
        std::thread::sleep(Duration::from_millis(300));
        // a call after close starts a fresh actor + browser.
        let reused = navigate(&url).expect("should start a fresh browser after close");
        assert!(reused.contains("Chaty Test"));

        shutdown();
        let _ = std::fs::remove_file(&path);
    }

    // Toggling Settings → Code's hidden-browser preference must close the
    // running browser, or the setting silently applies "next session".
    /// These tests share the one global browser handle, so they must not run
    /// concurrently — CI runs the suite in parallel, where two of them
    /// installing and clearing that handle around each other made a real
    /// invariant look broken.
    static BROWSER_TEST_LOCK: Mutex<()> = Mutex::new(());
    fn serial_browser() -> std::sync::MutexGuard<'static, ()> {
        BROWSER_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner())
    }

    #[test]
    fn headless_toggle_closes_the_open_browser() {
        let _serial = serial_browser();
        let start = HEADLESS_PREF.load(std::sync::atomic::Ordering::Relaxed);
        let (tx, _rx) = std::sync::mpsc::channel::<BrowserCmd>();
        *BROWSER.lock().unwrap() = Some((0, tx));
        // Same value → no restart (don't kill a browser for a no-op write).
        set_headless(start);
        assert!(BROWSER.lock().unwrap().is_some(), "no-op toggle must keep the browser");
        // Changed value → the actor is dropped so the next call relaunches.
        set_headless(!start);
        assert!(BROWSER.lock().unwrap().is_none(), "changed toggle must close the browser");
        set_headless(start); // restore the process-wide default
        *BROWSER.lock().unwrap() = None;
    }

    /// A browser thread that dies takes its handle with it. Left cached, the
    /// dead sender failed every later call with "the browser is closed" and
    /// nothing ever replaced it — the tool was gone until the app restarted.
    #[test]
    fn a_dead_browser_thread_clears_its_handle() {
        let _serial = serial_browser();
        let (tx, rx) = std::sync::mpsc::channel::<BrowserCmd>();
        *BROWSER.lock().unwrap() = Some((0, tx));

        std::thread::spawn(move || {
            let _forget = super::ForgetOnExit(0);
            let _rx = rx;
            panic!("the actor gave up");
        })
        .join()
        .expect_err("the fixture must actually panic");

        assert!(
            BROWSER.lock().unwrap().is_none(),
            "a dead actor must not leave a sender nothing can reach"
        );
    }

    /// ...and it must not take the NEXT actor's handle with it. A close and a
    /// relaunch overlap: the outgoing actor finishes its teardown after the
    /// incoming one is already cached. Wiping the cache blindly there left
    /// every later call building a browser of its own — navigation "worked"
    /// and every read came back blank.
    #[test]
    fn a_dead_browser_thread_leaves_its_successor_alone() {
        let _serial = serial_browser();
        let (old_tx, old_rx) = std::sync::mpsc::channel::<BrowserCmd>();
        let (new_tx, _new_rx) = std::sync::mpsc::channel::<BrowserCmd>();
        *BROWSER.lock().unwrap() = Some((1, old_tx));

        // The successor registers while the outgoing actor is still winding up.
        *BROWSER.lock().unwrap() = Some((2, new_tx));
        std::thread::spawn(move || {
            let _forget = super::ForgetOnExit(1);
            let _rx = old_rx;
        })
        .join()
        .expect("fixture");

        assert!(
            matches!(*BROWSER.lock().unwrap(), Some((2, _))),
            "the outgoing actor cleared the browser its successor had just installed"
        );
        *BROWSER.lock().unwrap() = None;
    }

    // The async-settle watcher is injected as text; a botched edit would break
    // AJAX-confirmation detection silently (the whole point of the fix).
    #[test]
    fn settle_scripts_keep_their_contract() {
        assert!(SETTLE_INSTALL_JS.contains("window.__chatyWatch"));
        assert!(SETTLE_INSTALL_JS.contains("MutationObserver"));
        assert!(SETTLE_INSTALL_JS.contains("XMLHttpRequest.prototype.send"));
        assert!(SETTLE_INSTALL_JS.contains("window.fetch"));
        // Poll must report both halves the waiter parses: "pending:sinceMs".
        assert!(SETTLE_POLL_JS.contains("w.pending+':'+"));
        assert!(SETTLE_POLL_JS.contains("'none'"));
    }

    // Canvas's headless one-shot capture: a PNG + the page's console, with no
    // interactive-browser window involved.
    #[test]
    #[ignore]
    fn capture_headless_returns_png_and_console() {
        if chrome_path().is_none() { eprintln!("SKIP: no Chrome"); return; }
        let html = "<!doctype html><title>Cap</title><body style='background:#123'>            <h1>Hi</h1><script>console.error('cap-err-7')</script></body>";
        let path = std::env::temp_dir().join(format!("chaty-cap-{}.html", std::process::id()));
        std::fs::write(&path, html).unwrap();
        let url = format!("file://{}", path.display());
        let (png, console) = capture_headless(&url).expect("capture");
        assert!(png.len() > 1000 && &png[1..4] == b"PNG");
        assert!(console.contains("cap-err-7"), "console should be captured: {console}");
        let _ = std::fs::remove_file(&path);
    }

    /// browser_eval runs as the console does and says what it got back.
    ///   CHATY_BROWSER_HEADLESS=1 cargo test --lib eval_runs_like -- --ignored --test-threads=1
    #[test]
    #[ignore]
    fn eval_runs_like_the_console_and_shows_what_it_returns() {
        if chrome_path().is_none() {
            eprintln!("SKIP: no Chrome found");
            return;
        }
        crate::agent::agent_set_session("eval-test".into());
        navigate("data:text/html,<title>ev</title><body><ul><li class='a'>one</li><li>two</li></ul><input id='q' value='hi'></body>")
            .expect("navigate");
        // Top-level await; the last expression's value is the result.
        assert_eq!(eval("const n = await Promise.resolve(41); n + 1").unwrap(), "42");
        // The same const again on the next call, as the console allows.
        assert_eq!(eval("const n = 7; n * 6").unwrap(), "42");
        // A body that returns runs as an async function.
        assert_eq!(eval("const xs = [1, 2, 3];\nreturn xs.reduce((a, b) => a + b, 0) * 7;").unwrap(), "42");
        assert_eq!(eval("await new Promise(r => setTimeout(r, 50)); return 'waited';").unwrap(), "waited");
        // Elements and node lists read as what they are, not {}.
        let li = eval("document.querySelector('li.a')").unwrap();
        assert!(li.contains("<li class=\"a\">one"), "{li}");
        let all = eval("document.querySelectorAll('li')").unwrap();
        assert!(all.starts_with('[') && all.contains("one") && all.contains("two"), "{all}");
        let input = eval("document.getElementById('q')").unwrap();
        assert!(input.contains("value=\"hi\""), "{input}");
        // Maps, cycles, primitives.
        let m = eval("new Map([['k', 1]])").unwrap();
        assert!(m.contains("\"k\": 1"), "{m}");
        let c = eval("const o = {name: 'x'}; o.self = o; o").unwrap();
        assert!(c.contains("[Circular]") && c.contains("\"name\": \"x\""), "{c}");
        assert_eq!(eval("undefined").unwrap(), "undefined");
        assert_eq!(eval("'plain'").unwrap(), "plain");
        assert_eq!(eval("document.title").unwrap(), "ev");
        // An error says what it was.
        let e = eval("nope.nothing").unwrap_err();
        assert!(e.contains("ReferenceError"), "{e}");
        // A huge result is cut, and says how big it was.
        let big = eval("'x'.repeat(50000)").unwrap();
        assert!(big.chars().count() < 12_000 && big.contains("50000"), "{} chars", big.chars().count());
        shutdown();
        crate::agent::agent_set_session(String::new());
    }

    /// A promise that never settles, and a loop that never ends, are given up
    /// on in time — and the page they ran in is still the page. Before, the
    /// 30 s CDP wait read as a dead browser: it was relaunched, the code run
    /// again on a blank page.
    #[test]
    #[ignore]
    fn eval_gives_up_on_what_never_ends_and_keeps_the_page() {
        if chrome_path().is_none() {
            eprintln!("SKIP: no Chrome found");
            return;
        }
        navigate("data:text/html,<title>keep</title><body>KEEP-ME</body>").expect("navigate");
        eval("window.mark = 'still-here'").unwrap();
        let t0 = Instant::now();
        let e = eval("await new Promise(() => {})").unwrap_err();
        assert!(e.contains("20"), "{e}");
        assert!(t0.elapsed() < Duration::from_secs(28), "{:?}", t0.elapsed());
        assert_eq!(eval("window.mark").unwrap(), "still-here");
        let t1 = Instant::now();
        let looped = eval("while (true) {}");
        assert!(looped.is_err(), "{looped:?}");
        assert!(t1.elapsed() < Duration::from_secs(25), "{:?}", t1.elapsed());
        assert_eq!(eval("window.mark").unwrap(), "still-here");
        shutdown();
    }

    /// A click that opens a tab is followed; the tabs are listed, switched and
    /// closed; and each Code session browses its own tabs — one never lands
    /// on another's page, lists its tabs, or closes them.
    #[test]
    #[ignore]
    fn tabs_follow_what_a_click_opens_and_each_session_keeps_its_own() {
        if chrome_path().is_none() {
            eprintln!("SKIP: no Chrome found");
            return;
        }
        let dir = std::env::temp_dir().join(format!("chaty-tabs-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let page = |name: &str, body: &str| {
            let f = dir.join(name);
            std::fs::write(&f, body).unwrap();
            format!("file://{}", f.display())
        };
        let a = page("a.html", "<title>Page A</title><body><a href='b.html' target='_blank'>OPEN-B</a> A-BODY</body>");
        page("b.html", "<title>Page B</title><body>B-BODY</body>");
        let c = page("c.html", "<title>Page C</title><body>C-BODY</body>");

        crate::agent::agent_set_session("sess-A".into());
        navigate(&a).expect("navigate a");
        let clicked = click(None, Some("OPEN-B".into())).expect("click");
        assert!(clicked.contains("B-BODY"), "the click should land on the tab it opened: {clicked}");
        assert_eq!(eval("document.title").unwrap(), "Page B");
        let list = tabs("list", None, None).unwrap();
        assert!(list.contains("Page A") && list.contains("Page B"), "{list}");
        // Exactly these two: no tab of nobody's (the window's first) among them.
        assert!(list.contains("2. ") && !list.contains("3. "), "{list}");
        let back = tabs("select", Some(1), None).unwrap();
        assert!(back.contains("A-BODY"), "{back}");
        assert_eq!(eval("document.title").unwrap(), "Page A");

        // Another session starts on a blank tab of its own.
        crate::agent::agent_set_session("sess-B".into());
        assert_eq!(eval("location.href").unwrap(), "about:blank");
        navigate(&c).expect("navigate c");
        let list_b = tabs("list", None, None).unwrap();
        assert!(list_b.contains("Page C") && !list_b.contains("Page A") && !list_b.contains("Page B"), "{list_b}");

        // Back in A: where it was, its tabs untouched by B.
        crate::agent::agent_set_session("sess-A".into());
        assert_eq!(eval("document.title").unwrap(), "Page A");
        let list_a = tabs("list", None, None).unwrap();
        assert!(!list_a.contains("Page C"), "{list_a}");

        // B closing its tabs leaves A browsing.
        close_for("sess-B");
        assert_eq!(eval("document.title").unwrap(), "Page A");
        // Closing A's second tab keeps A on its first.
        let closed = tabs("close", Some(2), None).unwrap();
        assert!(closed.contains("Page A") && !closed.contains("Page B"), "{closed}");
        // A session opens a tab on an address.
        let opened = tabs("new", None, Some(c.clone())).unwrap();
        assert!(opened.contains("C-BODY"), "{opened}");
        assert_eq!(eval("document.title").unwrap(), "Page C");

        // The last session closing: the browser goes.
        close_for("sess-A");
        let t0 = Instant::now();
        while BROWSER.lock().unwrap().is_some() && t0.elapsed() < Duration::from_secs(5) {
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(BROWSER.lock().unwrap().is_none(), "the browser should close with its last session's tabs");
        crate::agent::agent_set_session(String::new());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
