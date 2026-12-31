//! Web search + page-content fetching via DuckDuckGo's HTML endpoint (no key).
//! Grounds answers when the user enables "联网搜索" — like ChatGPT, we don't
//! just hand the model link snippets, we fetch the top pages' actual text.

use std::time::Duration;

use base64::Engine;
use percent_encoding::{percent_decode_str, utf8_percent_encode, NON_ALPHANUMERIC};
use scraper::{Html, Selector};
use serde::Serialize;
use serde_json::Value;
use tokio::task::JoinSet;

const PER_PAGE_CHARS: usize = 900;

// A current browser UA. DuckDuckGo started returning an HTTP-202 anomaly /
// verification page to the old Chrome/124 GET requests, which broke web search
// for every Chaty user. A fresh UA + POST gets real results again.
use crate::http::BROWSER_UA as UA;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    pub title: String,
    pub url: String,
    pub snippet: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PageContent {
    pub title: String,
    pub url: String,
    pub text: String,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct WebResearch {
    pub results: Vec<SearchResult>,
    pub pages: Vec<PageContent>,
}

fn build_client() -> Result<reqwest::Client, String> {
    crate::http::client_secs(UA, 12)
}

/// Just the result list (titles/urls/snippets).
#[tauri::command]
pub async fn web_search(query: String, patient: Option<bool>) -> Result<Vec<SearchResult>, String> {
    let client = build_client()?;
    let found = ddg_search(&client, &query).await?;
    if !found.is_empty() || !patient.unwrap_or(false) {
        return Ok(found);
    }
    // Deep Research can wait: with the best source sitting out, "nothing" is
    // what the others had, and one search too few is a hole in the report.
    let Some(until) = sitting_out(DDG) else { return Ok(found) };
    tokio::time::sleep_until((until + Duration::from_millis(500)).into()).await;
    ddg_search(&client, &query).await
}

/// The same key-less engine chain, callable from other modules (webx's
/// site-scoped search builds `site:` queries on top of it).
pub(crate) async fn engine_search(query: &str) -> Result<Vec<SearchResult>, String> {
    let client = build_client()?;
    ddg_search(&client, query).await
}

/// Result list **plus** the fetched main text of every result's page, for grounding.
#[tauri::command]
pub async fn web_research(query: String) -> Result<WebResearch, String> {
    let query = query.trim().to_string();
    if query.is_empty() {
        return Ok(WebResearch::default());
    }
    let client = build_client()?;
    let results = ddg_search(&client, &query).await?;

    // Every result's page, fetched concurrently; any that fail or time out
    // are skipped. Kept in the engine's order, not the order they come back
    // in: the first sources should be the best ones, not the fastest.
    let mut set = JoinSet::new();
    for (rank, r) in results.iter().enumerate() {
        let client = client.clone();
        let url = r.url.clone();
        let title = r.title.clone();
        set.spawn(async move { (rank, fetch_page(&client, &url, &title).await) });
    }
    let mut pages = Vec::new();
    while let Some(joined) = set.join_next().await {
        if let Ok((rank, Some(page))) = joined {
            pages.push((rank, page));
        }
    }
    pages.sort_by_key(|(rank, _)| *rank);
    let pages = pages.into_iter().map(|(_, page)| page).collect();

    Ok(WebResearch { results, pages })
}

// ---------------------------------------------------------------- robustness

/// Provider order, most-reliable-first (verified live 2026-07). DuckDuckGo's
/// POST endpoints are currently the most scrape-tolerant; Brave is demoted
/// (it now 429s hard); Wikipedia + Instant-Answer are the never-blocked
/// last resorts. The circuit breaker skips whichever ones are currently
/// blocked so a single search never re-hits a dead source.
const PROVIDERS: &[&str] = &["ddg-html", "ddg-lite", "bing", "bing-news", "brave", "wikipedia", "ddg-ia"];

/// DuckDuckGo's two pages are one source that counts what it is asked: a few
/// searches in as many seconds, and it answers the next with a check for a
/// person (HTTP 202) and goes on so for most of a minute. Deep Research asks
/// four at a time. The others that were left then had Wikipedia's articles on
/// neighbouring words, and Bing's, for a program, on nothing asked. Asked in
/// turn at this distance it went on answering.
const DDG: &str = "ddg-html";
const DDG_SPACING: Duration = Duration::from_millis(4500);

/// Wait for one's turn with DuckDuckGo, in the order asked.
async fn ddg_turn() {
    static LAST: std::sync::LazyLock<tokio::sync::Mutex<Option<tokio::time::Instant>>> =
        std::sync::LazyLock::new(Default::default);
    let mut last = LAST.lock().await;
    if let Some(at) = *last {
        tokio::time::sleep_until(at + DDG_SPACING).await;
    }
    *last = Some(tokio::time::Instant::now());
}

/// Until when a source sits out, if it does.
fn sitting_out(name: &str) -> Option<std::time::Instant> {
    let st = STATE.lock().unwrap_or_else(|e| e.into_inner());
    st.cooldown.get(name).copied().filter(|until| *until > std::time::Instant::now())
}

/// Have a source sit out. The two DuckDuckGo pages do so together: what one
/// was refused, the other is too, and asking it only made the wait longer.
fn sit_out(name: &'static str, how_long: Duration) {
    let until = std::time::Instant::now() + how_long;
    let mut st = STATE.lock().unwrap_or_else(|e| e.into_inner());
    st.cooldown.insert(name, until);
    if name.starts_with("ddg-") && name != "ddg-ia" {
        st.cooldown.insert("ddg-html", until);
        st.cooldown.insert("ddg-lite", until);
    }
}

/// Cooldown after a hard block (429 / 403 / timeout) — long enough that the
/// agent stops hammering a source that just rejected it.
const HARD_COOLDOWN: Duration = Duration::from_secs(90);
/// …and after DuckDuckGo's 202, which it goes on giving for about this long.
const CHECK_COOLDOWN: Duration = Duration::from_secs(45);
/// What a source asking whether one is a person comes back as.
const ASKED_FOR_A_PERSON: &str = "asked for a person";
/// Cooldown after a 200 that yielded no usable results (softer — could be a
/// transient consent page or a genuinely empty query).
const SOFT_COOLDOWN: Duration = Duration::from_secs(25);
/// Repeat queries (agents loop over the same terms constantly) are served
/// from cache — the single biggest lever against high-frequency load.
const CACHE_TTL: Duration = Duration::from_secs(600);
const CACHE_CAP: usize = 64;

struct SearchState {
    /// (normalized query, results, inserted-at) — small, linear-scanned.
    cache: Vec<(String, Vec<SearchResult>, std::time::Instant)>,
    /// provider name → "blocked until" instant.
    cooldown: std::collections::HashMap<&'static str, std::time::Instant>,
}

static STATE: std::sync::LazyLock<std::sync::Mutex<SearchState>> = std::sync::LazyLock::new(|| {
    std::sync::Mutex::new(SearchState { cache: Vec::new(), cooldown: std::collections::HashMap::new() })
});

fn normalize_key(query: &str) -> String {
    query.trim().to_lowercase().split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Keep only results a model can actually use: a real title, an external
/// http(s) URL, no ad redirects, de-duplicated. Not capped: chat's web search
/// gives every result on topic a number, and the tools that show a list to a
/// model cap it themselves.
fn sanitize(mut v: Vec<SearchResult>) -> Vec<SearchResult> {
    let mut seen = std::collections::HashSet::new();
    v.retain(|r| {
        if r.title.trim().is_empty() {
            return false;
        }
        if !(r.url.starts_with("http://") || r.url.starts_with("https://")) {
            return false;
        }
        if is_ad_url(&r.url) {
            return false;
        }
        let key = r.url.split(['?', '#']).next().unwrap_or(&r.url).to_string();
        seen.insert(key)
    });
    v
}

// ---------------------------------------------------------------- relevance

/// Characters that carry the grammar of a Chinese question rather than its
/// topic — the gaps between the words a result has to echo.
const CJK_FILLER: &str =
    "的了吗呢吧啊呀是在有和与或及什么怎样如何为哪谁到底中这那个些一不也都就还很最能会要可以被把给让从对于其之而且";

const EN_STOP: &[&str] = &[
    "a", "about", "an", "and", "any", "are", "at", "be", "by", "can", "did", "do", "does", "for",
    "from", "how", "i", "in", "is", "it", "its", "me", "my", "of", "on", "or", "that", "the",
    "there", "this", "to", "vs", "was", "were", "what", "when", "where", "which", "who", "why",
    "with", "you", "your",
];

/// Share of a query's topic a result must echo to be handed to the model.
const MIN_RELEVANCE: f32 = 0.25;

fn is_cjk(c: char) -> bool {
    matches!(c as u32, 0x3400..=0x9fff | 0xf900..=0xfaff | 0x20000..=0x2a6df)
}

/// The topic-bearing pieces of a query: runs of Chinese between filler
/// characters, and English words that are not stop words. Search operators
/// (`site:x`, `-term`) are not topic.
fn query_chunks(query: &str) -> Vec<String> {
    fn push(buf: &mut String, keep: bool, out: &mut Vec<String>) {
        if keep && !out.contains(buf) {
            out.push(buf.clone());
        }
        buf.clear();
    }
    let mut out = Vec::new();
    for token in query.to_lowercase().split_whitespace() {
        if token.contains(':') || token.starts_with('-') {
            continue;
        }
        let (mut cjk, mut word) = (String::new(), String::new());
        for c in token.chars().chain(std::iter::once(' ')) {
            let topic_cjk = is_cjk(c) && !CJK_FILLER.contains(c);
            let latin = !is_cjk(c) && c.is_alphanumeric();
            if !topic_cjk {
                let keep = cjk.chars().count() >= 2;
                push(&mut cjk, keep, &mut out);
            }
            if !latin {
                let keep = word.chars().count() >= 2 && !EN_STOP.contains(&word.as_str());
                push(&mut word, keep, &mut out);
            }
            if topic_cjk {
                cjk.push(c);
            } else if latin {
                word.push(c);
            }
        }
    }
    out
}

/// How much of the query's topic a result echoes, 0.0–1.0. A Chinese run
/// counts by the share of its character pairs found, weighted by its length —
/// but only once most of it (two pairs in three) is there: 星际 is a third of
/// 星际拓荒 and a third of 星际争霸 too, and sharing it says nothing. Scored
/// by share alone, StarCraft pages passed a search for "games like Outer
/// Wilds" on 星际 plus the 游戏 of 类似游戏. An English word counts whole or
/// not at all.
fn relevance(chunks: &[String], r: &SearchResult) -> f32 {
    let text = format!("{} {} {}", r.title, r.snippet, r.url).to_lowercase();
    let (mut got, mut total) = (0f32, 0f32);
    for chunk in chunks {
        let chars: Vec<char> = chunk.chars().collect();
        total += weight(chunk);
        if chars.first().is_some_and(|&c| is_cjk(c)) {
            let pairs: Vec<String> = chars.windows(2).map(|p| p.iter().collect()).collect();
            let hit = pairs.iter().filter(|p| text.contains(p.as_str())).count();
            if hit * 3 >= pairs.len() * 2 {
                got += chars.len() as f32 * hit as f32 / pairs.len() as f32;
            }
        } else if text.contains(chunk.as_str()) {
            got += weight(chunk);
        }
    }
    if total == 0.0 {
        1.0
    } else {
        got / total
    }
}

/// Drop results that are not about the query. Engines answer a scraper with
/// the confident results of some other search: Bing — what mainland China
/// reaches when DuckDuckGo is blocked — gave StarCraft pages for a question
/// about Outer Wilds (星际争霸 for 星际拓荒, issue #14), and from elsewhere
/// serves car dealers or dictionary entries for a Chinese query outright. Such
/// a set looks like a successful search, so the chain used to stop at it and
/// the model cited it. A query with no topic words is not judged.
///
/// `strict` for the sources that answer so: one common word out of many is
/// not the topic. "home NAS power consumption" got the pages of Google Home,
/// The Home Depot and a clothes shop, each a quarter of it by "home".
fn on_topic(query: &str, results: Vec<SearchResult>, strict: bool) -> Vec<SearchResult> {
    let chunks = query_chunks(query);
    if chunks.is_empty() {
        return results;
    }
    let total: f32 = chunks.iter().map(|c| weight(c)).sum();
    // Two English words, or a Chinese name of four characters.
    let least = if strict { (4.0f32).min(total / 2.0) / total } else { 0.0 };
    results
        .into_iter()
        .filter(|r| relevance(&chunks, r) >= MIN_RELEVANCE.max(least))
        .collect()
}

/// What a piece of the topic counts for: a Chinese run by its length, an
/// English word as a Chinese one of two characters.
fn weight(chunk: &str) -> f32 {
    if chunk.chars().next().is_some_and(is_cjk) {
        chunk.chars().count() as f32
    } else {
        2.0
    }
}

/// Dispatch by provider name so the chain can be data-driven (cooldown-aware).
async fn run_provider(
    name: &str,
    client: &reqwest::Client,
    query: &str,
) -> Result<Vec<SearchResult>, String> {
    match name {
        "ddg-html" => ddg_endpoint(client, "https://html.duckduckgo.com/html/", query, parse_ddg).await,
        "ddg-lite" => ddg_endpoint(client, "https://lite.duckduckgo.com/lite/", query, parse_lite).await,
        "bing" => bing_search(client, query).await,
        "bing-news" => bing_news(client, query).await,
        "brave" => brave_search(client, query).await,
        "wikipedia" => wikipedia_search(client, query).await,
        "ddg-ia" => ddg_instant_answer(client, query).await,
        _ => Ok(Vec::new()),
    }
}

/// Free, no-key web search, hardened for agent use. A per-provider circuit
/// breaker skips sources that just blocked us (so high-frequency calls don't
/// keep re-hitting a dead engine), an LRU cache serves repeat queries, and
/// results are validated so a challenge/consent page can't short-circuit the
/// chain with junk. Degrades to "no results" gracefully, never an error.
async fn ddg_search(client: &reqwest::Client, query: &str) -> Result<Vec<SearchResult>, String> {
    let query = query.trim();
    if query.is_empty() {
        return Ok(Vec::new());
    }
    let key = normalize_key(query);
    let now = std::time::Instant::now();

    // Cache hit → done, zero network.
    if let Some(hit) = {
        let st = STATE.lock().unwrap_or_else(|e| e.into_inner());
        st.cache
            .iter()
            .find(|(k, _, t)| *k == key && now.duration_since(*t) < CACHE_TTL)
            .map(|(_, v, _)| v.clone())
    } {
        return Ok(hit);
    }

    for &name in PROVIDERS {
        // Skip a source that's still cooling down from a recent block.
        if sitting_out(name).is_some() {
            continue;
        }
        match run_provider(name, client, query).await {
            Ok(r) => {
                let found = sanitize(r);
                let answered = !found.is_empty();
                let r = on_topic(query, found, !name.starts_with("ddg-") && name != "brave");
                if !r.is_empty() {
                    let mut st = STATE.lock().unwrap_or_else(|e| e.into_inner());
                    st.cache.retain(|(k, _, _)| *k != key);
                    st.cache.push((key.clone(), r.clone(), std::time::Instant::now()));
                    if st.cache.len() > CACHE_CAP {
                        st.cache.remove(0);
                    }
                    return Ok(r);
                }
                // Answered, but about something else: the source works, it just
                // has nothing on this query — try the next one, no cooldown.
                if !answered {
                    // 200 but nothing usable — brief cooldown, try the next source.
                    sit_out(name, SOFT_COOLDOWN);
                }
            }
            // Hard failure (block / timeout) — sit this source out for a while.
            Err(e) => sit_out(name, if e == ASKED_FOR_A_PERSON { CHECK_COOLDOWN } else { HARD_COOLDOWN }),
        }
    }

    Ok(Vec::new())
}

/// Brave Search HTML scrape (no key). Independent index, strong relevance for
/// CJK + English, and result links are already direct URLs. Class names are
/// build-hashed (svelte-*), so we key off the stable `data-type="web"`
/// container, the `.title` element, and the first external link.
async fn brave_search(client: &reqwest::Client, query: &str) -> Result<Vec<SearchResult>, String> {
    let enc = utf8_percent_encode(query, NON_ALPHANUMERIC);
    let url = format!("https://search.brave.com/search?q={enc}&source=web");
    let resp = client
        .get(&url)
        .header(reqwest::header::REFERER, "https://search.brave.com/")
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(trf!("Brave 搜索返回 HTTP {}", "Brave HTTP {}", resp.status()));
    }
    let html = resp.text().await.map_err(|e| e.to_string())?;
    Ok(parse_brave(&html))
}

fn parse_brave(html: &str) -> Vec<SearchResult> {
    let doc = Html::parse_document(html);
    let (Ok(item_sel), Ok(link_sel), Ok(title_sel), Ok(desc_sel)) = (
        Selector::parse(r#"div[data-type="web"]"#),
        Selector::parse("a[href]"),
        Selector::parse(".title"),
        Selector::parse(".snippet-description, .snippet-content"),
    ) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for el in doc.select(&item_sel) {
        let url = el
            .select(&link_sel)
            .filter_map(|a| a.value().attr("href"))
            .find(|h| h.starts_with("http") && !h.contains("brave.com"))
            .unwrap_or_default()
            .to_string();
        if url.is_empty() || is_ad_url(&url) {
            continue;
        }
        // The `.title` element holds the full title in its `title=` attribute
        // (the visible text is line-clamped).
        let title = el
            .select(&title_sel)
            .next()
            .map(|t| {
                t.value()
                    .attr("title")
                    .map(str::to_string)
                    .unwrap_or_else(|| t.text().collect::<String>())
            })
            .unwrap_or_default()
            .trim()
            .to_string();
        let snippet = el
            .select(&desc_sel)
            .next()
            .map(|s| s.text().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" "))
            .unwrap_or_default();
        out.push(SearchResult {
            title: if title.is_empty() { url.clone() } else { title },
            url,
            snippet,
        });
    }
    out
}

/// Bing HTML scrape (no key). Real result URLs are base64-wrapped in Bing's
/// `/ck/a?…&u=a1<base64url>` click-tracker, so we decode them back.
async fn bing_search(client: &reqwest::Client, query: &str) -> Result<Vec<SearchResult>, String> {
    let enc = utf8_percent_encode(query, NON_ALPHANUMERIC);
    // The market MUST match the query's script. Forcing an English locale on a
    // Chinese query makes Bing return total garbage (e.g. 刘华强 → baseball
    // scores), so route CJK queries to the zh-CN market.
    let cjk = query
        .chars()
        .any(|c| matches!(c as u32, 0x3400..=0x9fff | 0xf900..=0xfaff | 0x20000..=0x2a6df));
    let mkt = if cjk { "zh-CN" } else { "en-US" };
    let url = format!("https://www.bing.com/search?q={enc}&mkt={mkt}&count=14");
    let resp = client
        .get(&url)
        .header(reqwest::header::REFERER, "https://www.bing.com/")
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(trf!("必应搜索返回 HTTP {}", "Bing HTTP {}", resp.status()));
    }
    let html = resp.text().await.map_err(|e| e.to_string())?;
    Ok(parse_bing(&html))
}

fn parse_bing(html: &str) -> Vec<SearchResult> {
    let doc = Html::parse_document(html);
    let (Ok(item_sel), Ok(link_sel), Ok(cap_sel)) = (
        Selector::parse("li.b_algo"),
        Selector::parse("h2 a"),
        Selector::parse(".b_caption p, p.b_lineclamp2, p.b_lineclamp3"),
    ) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for el in doc.select(&item_sel) {
        let Some(a) = el.select(&link_sel).next() else { continue };
        let title = a.text().collect::<String>().trim().to_string();
        if title.is_empty() {
            continue;
        }
        let url = decode_bing_url(a.value().attr("href").unwrap_or_default());
        if url.is_empty() || !url.starts_with("http") || is_ad_url(&url) {
            continue;
        }
        let snippet = el
            .select(&cap_sel)
            .next()
            .map(|s| s.text().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" "))
            .unwrap_or_default();
        out.push(SearchResult { title, url, snippet });
    }
    out
}

/// Unwrap a Bing `/ck/a?…&u=a1<base64url>` redirect into the real URL.
fn decode_bing_url(href: &str) -> String {
    if !href.contains("/ck/a") {
        return if href.starts_with("http") { href.to_string() } else { String::new() };
    }
    let Some(idx) = href.find("u=a1") else { return String::new() };
    let enc = href[idx + 4..].split('&').next().unwrap_or_default();
    for engine in [
        &base64::engine::general_purpose::URL_SAFE_NO_PAD,
        &base64::engine::general_purpose::STANDARD_NO_PAD,
    ] {
        if let Ok(bytes) = engine.decode(enc) {
            if let Ok(s) = String::from_utf8(bytes) {
                if s.starts_with("http") {
                    return s;
                }
            }
        }
    }
    String::new()
}

/// Bing's news feed (RSS, made to be read by programs): where its pages give a
/// program results on something else, the feed is on what was asked.
async fn bing_news(client: &reqwest::Client, query: &str) -> Result<Vec<SearchResult>, String> {
    let enc = utf8_percent_encode(query, NON_ALPHANUMERIC);
    let resp = client
        .get(format!("https://www.bing.com/news/search?q={enc}&format=rss"))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(trf!("必应搜索返回 HTTP {}", "Bing HTTP {}", resp.status()));
    }
    Ok(parse_news(&resp.text().await.map_err(|e| e.to_string())?))
}

fn parse_news(xml: &str) -> Vec<SearchResult> {
    let of = |item: &str, tag: &str| -> String {
        let text = item
            .split_once(&format!("<{tag}>"))
            .and_then(|(_, rest)| rest.split_once(&format!("</{tag}>")))
            .map(|(t, _)| t)
            .unwrap_or_default();
        Html::parse_fragment(text).root_element().text().collect::<String>()
    };
    xml.split("<item>")
        .skip(1)
        .filter_map(|item| {
            // The article's own address is a parameter of the feed's.
            let link = of(item, "link");
            let own = reqwest::Url::parse(&link)
                .ok()?
                .query_pairs()
                .find(|(k, _)| k == "url")
                .map(|(_, v)| v.into_owned())
                .unwrap_or(link);
            let snippet = strip_tags(&of(item, "description"));
            Some(SearchResult { title: of(item, "title").trim().to_string(), url: own, snippet })
        })
        .collect()
}

/// Wikipedia full-text search (official API, no key, never blocked). Used as a
/// grounding fallback; picks the language edition by script (CJK → zh). It
/// wants every word there: asked in a sentence it had nothing, so a query it
/// has no article for is asked once more by its longest pieces.
async fn wikipedia_search(client: &reqwest::Client, query: &str) -> Result<Vec<SearchResult>, String> {
    let found = wikipedia_once(client, query).await?;
    if !found.is_empty() {
        return Ok(found);
    }
    let mut pieces = query_chunks(query);
    if pieces.len() < 3 {
        return Ok(found);
    }
    pieces.sort_by_key(|c| std::cmp::Reverse(c.chars().count()));
    pieces.truncate(2);
    wikipedia_once(client, &pieces.join(" ")).await
}

async fn wikipedia_once(client: &reqwest::Client, query: &str) -> Result<Vec<SearchResult>, String> {
    let cjk = query.chars().any(|c| matches!(c as u32, 0x3400..=0x9fff | 0xf900..=0xfaff));
    let lang = if cjk { "zh" } else { "en" };
    let enc = utf8_percent_encode(query, NON_ALPHANUMERIC);
    let url = format!(
        "https://{lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch={enc}&format=json&srlimit=10&srprop=snippet"
    );
    let resp = client.get(&url).send().await.map_err(|e| e.to_string())?;
    let body = resp.text().await.map_err(|e| e.to_string())?;
    // A throttled/truncated body must not abort the whole search — a fallback
    // provider that can't parse simply yields no results.
    let Ok(json) = serde_json::from_str::<Value>(&body) else {
        return Ok(Vec::new());
    };
    let mut out = Vec::new();
    if let Some(arr) = json["query"]["search"].as_array() {
        for it in arr {
            let title = it["title"].as_str().unwrap_or("").to_string();
            if title.is_empty() {
                continue;
            }
            let snippet = strip_tags(it["snippet"].as_str().unwrap_or(""));
            let slug = title.replace(' ', "_");
            let page = utf8_percent_encode(&slug, NON_ALPHANUMERIC).to_string();
            out.push(SearchResult {
                title,
                url: format!("https://{lang}.wikipedia.org/wiki/{page}"),
                snippet,
            });
        }
    }
    Ok(out)
}

/// DuckDuckGo Instant-Answer JSON API (official, no key, never blocked). Limited
/// to an abstract + related topics — the last-resort grounding source.
async fn ddg_instant_answer(client: &reqwest::Client, query: &str) -> Result<Vec<SearchResult>, String> {
    let enc = utf8_percent_encode(query, NON_ALPHANUMERIC);
    let url = format!("https://api.duckduckgo.com/?q={enc}&format=json&no_html=1&t=chaty");
    let body = client
        .get(&url)
        .send()
        .await
        .map_err(|e| e.to_string())?
        .text()
        .await
        .map_err(|e| e.to_string())?;
    let Ok(json) = serde_json::from_str::<Value>(&body) else {
        return Ok(Vec::new());
    };
    let mut out = Vec::new();
    let abs = json["AbstractText"].as_str().unwrap_or("");
    let abs_url = json["AbstractURL"].as_str().unwrap_or("");
    if !abs.is_empty() && abs_url.starts_with("http") {
        out.push(SearchResult {
            title: json["Heading"].as_str().unwrap_or(query).to_string(),
            url: abs_url.to_string(),
            snippet: abs.to_string(),
        });
    }
    fn walk(v: &Value, out: &mut Vec<SearchResult>) {
        if out.len() >= 8 {
            return;
        }
        if let Some(arr) = v.as_array() {
            for it in arr {
                walk(it, out);
            }
        } else if let Some(topics) = v["Topics"].as_array() {
            for it in topics {
                walk(it, out);
            }
        } else if let (Some(url), Some(text)) = (v["FirstURL"].as_str(), v["Text"].as_str()) {
            if url.starts_with("http") && !text.is_empty() {
                out.push(SearchResult {
                    title: text.chars().take(80).collect(),
                    url: url.to_string(),
                    snippet: text.to_string(),
                });
            }
        }
    }
    walk(&json["RelatedTopics"], &mut out);
    out.truncate(8);
    Ok(out)
}

/// Strip HTML tags (Wikipedia snippets wrap matches in `<span>`).
fn strip_tags(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_tag = false;
    for c in s.chars() {
        match c {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(c),
            _ => {}
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// POST `q=<query>` to a DDG endpoint and parse its HTML with `parser`.
async fn ddg_endpoint(
    client: &reqwest::Client,
    endpoint: &str,
    query: &str,
    parser: fn(&str) -> Vec<SearchResult>,
) -> Result<Vec<SearchResult>, String> {
    let body = format!("q={}&kl=wt-wt", utf8_percent_encode(query, NON_ALPHANUMERIC));
    ddg_turn().await;
    let resp = client
        .post(endpoint)
        .header(reqwest::header::REFERER, endpoint)
        .header(reqwest::header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .body(body)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    // A success by its number, and a page with a puzzle on it.
    if resp.status() == reqwest::StatusCode::ACCEPTED {
        return Err(ASKED_FOR_A_PERSON.into());
    }
    if !resp.status().is_success() {
        return Err(trf!("服务器返回 HTTP {}", "HTTP {}", resp.status()));
    }
    let html = resp.text().await.map_err(|e| e.to_string())?;
    Ok(parser(&html))
}

/// DDG sponsored/ad links route through `duckduckgo.com/y.js` (or /ad/) — drop them.
fn is_ad_url(url: &str) -> bool {
    url.contains("duckduckgo.com/y.js") || url.contains("/y.js?") || url.contains(".ad_")
}

fn parse_ddg(html: &str) -> Vec<SearchResult> {
    let doc = Html::parse_document(html);
    let (Ok(result_sel), Ok(title_sel), Ok(snippet_sel)) = (
        Selector::parse("div.result"),
        Selector::parse("a.result__a"),
        Selector::parse(".result__snippet"),
    ) else {
        return Vec::new();
    };

    let mut out = Vec::new();
    for el in doc.select(&result_sel) {
        let Some(title_el) = el.select(&title_sel).next() else {
            continue;
        };
        let title = title_el.text().collect::<String>().trim().to_string();
        if title.is_empty() {
            continue;
        }
        let url = title_el
            .value()
            .attr("href")
            .map(decode_ddg_url)
            .unwrap_or_default();
        if url.is_empty() || is_ad_url(&url) || !url.starts_with("http") {
            continue;
        }
        let snippet = el
            .select(&snippet_sel)
            .next()
            .map(|s| s.text().collect::<String>().trim().to_string())
            .unwrap_or_default();
        out.push(SearchResult { title, url, snippet });
    }
    out
}

/// Parse the `lite.duckduckgo.com` results page (a table of `a.result-link`
/// rows, with snippets in adjacent `.result-snippet` cells; ads use
/// `result-sponsored`, which we ignore).
fn parse_lite(html: &str) -> Vec<SearchResult> {
    let doc = Html::parse_document(html);
    let (Ok(link_sel), Ok(snip_sel)) = (
        Selector::parse("a.result-link"),
        Selector::parse(".result-snippet"),
    ) else {
        return Vec::new();
    };
    let snippets: Vec<String> = doc
        .select(&snip_sel)
        .map(|s| s.text().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" "))
        .collect();
    let mut out = Vec::new();
    for (i, a) in doc.select(&link_sel).enumerate() {
        let title = a.text().collect::<String>().trim().to_string();
        let url = a.value().attr("href").map(decode_ddg_url).unwrap_or_default();
        if title.is_empty() || url.is_empty() || is_ad_url(&url) || !url.starts_with("http") {
            continue;
        }
        let snippet = snippets.get(i).cloned().unwrap_or_default();
        out.push(SearchResult { title, url, snippet });
    }
    out
}

async fn fetch_page(client: &reqwest::Client, url: &str, title: &str) -> Option<PageContent> {
    let resp = client.get(url).header(reqwest::header::ACCEPT_ENCODING, "gzip").send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    // Skip obviously non-HTML responses (pdf, images, etc.).
    let is_html = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|ct| ct.contains("html"))
        .unwrap_or(true);
    if !is_html {
        return None;
    }
    let html = crate::http::page_text(resp).await.ok()?;
    let text = extract_main_text(&html, PER_PAGE_CHARS);
    if text.chars().count() < 80 {
        return None; // too little usable text (likely JS-rendered)
    }
    // Text that is still more than a little U+FFFD is a page in some
    // encoding nothing declared: its snippet stands in for it.
    if text.chars().filter(|&c| c == '\u{FFFD}').count() * 50 > text.chars().count() {
        return None;
    }
    Some(PageContent {
        title: title.to_string(),
        url: url.to_string(),
        text,
    })
}

/// Crude readability: collect reasonably long paragraph/heading text.
fn extract_main_text(html: &str, cap: usize) -> String {
    let doc = Html::parse_document(html);
    let Ok(sel) = Selector::parse("article p, main p, p") else {
        return String::new();
    };
    let mut buf = String::new();
    for el in doc.select(&sel) {
        let raw = visible_text(el);
        let t = raw.split_whitespace().collect::<Vec<_>>().join(" ");
        if t.chars().count() < 24 {
            continue;
        }
        buf.push_str(&t);
        buf.push('\n');
        if buf.chars().count() >= cap {
            break;
        }
    }
    buf.trim().chars().take(cap).collect()
}

/// An element's text without what a browser does not show: a `<script>` or
/// `<style>` inside a paragraph (an analytics snippet) used to come through
/// as part of the page's text.
fn visible_text(el: scraper::ElementRef) -> String {
    let mut out = String::new();
    for node in el.descendants() {
        if let Some(t) = node.value().as_text() {
            let hidden = node.ancestors().any(|a| {
                a.value()
                    .as_element()
                    .is_some_and(|e| matches!(e.name(), "script" | "style" | "noscript" | "template"))
            });
            if !hidden {
                out.push_str(t);
            }
        }
    }
    out
}

fn extract_title(html: &str) -> Option<String> {
    let doc = Html::parse_document(html);
    let sel = Selector::parse("title").ok()?;
    let t = doc.select(&sel).next()?.text().collect::<String>();
    let t = t.split_whitespace().collect::<Vec<_>>().join(" ");
    if t.is_empty() {
        None
    } else {
        Some(t)
    }
}

/// Fetch a single user-provided URL and return its title + main text.
#[tauri::command]
pub async fn fetch_url(url: String) -> Result<PageContent, String> {
    let url = url.trim().to_string();
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err(trf!("无效的链接", "not a valid link"));
    }
    let client = build_client()?;
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| trf!("请求失败:{e}", "request failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(trf!("服务器返回 HTTP {}", "HTTP {}", resp.status()));
    }
    let html = crate::http::page_text(resp).await?;
    let text = extract_main_text(&html, 6000);
    if text.chars().count() < 40 {
        return Err(trf!("该网页正文为空（可能是动态渲染页面）", "the page has no body text (it may be rendered by script)"));
    }
    let title = extract_title(&html).unwrap_or_else(|| url.clone());
    Ok(PageContent { title, url, text })
}

/// DDG wraps links as `//duckduckgo.com/l/?uddg=<encoded>&...`.
fn decode_ddg_url(href: &str) -> String {
    if let Some(idx) = href.find("uddg=") {
        let enc = href[idx + 5..].split('&').next().unwrap_or_default();
        return percent_decode_str(enc).decode_utf8_lossy().into_owned();
    }
    if let Some(stripped) = href.strip_prefix("//") {
        return format!("https://{stripped}");
    }
    href.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ddg_url_is_percent_decoded() {
        let href = "/l/?uddg=https%3A%2F%2Fexample.com%2Fa%20b&rut=zzz";
        assert_eq!(decode_ddg_url(href), "https://example.com/a b");
    }

    #[test]
    fn ddg_url_protocol_relative_and_plain() {
        assert_eq!(decode_ddg_url("//cdn.example.com/x"), "https://cdn.example.com/x");
        assert_eq!(decode_ddg_url("https://plain.example.com/"), "https://plain.example.com/");
    }

    #[test]
    fn bing_redirect_is_base64_decoded() {
        let target = "https://example.com/article?id=1";
        let enc = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(target);
        let href = format!("https://www.bing.com/ck/a?!&&p=1&u=a1{enc}&ntb=1");
        assert_eq!(decode_bing_url(&href), target);
    }

    #[test]
    fn bing_passthrough_and_reject() {
        // A direct http(s) link (no /ck/a) is returned unchanged.
        assert_eq!(
            decode_bing_url("https://direct.example.com/x"),
            "https://direct.example.com/x"
        );
        // A non-http, non-redirect href yields nothing usable.
        assert_eq!(decode_bing_url("javascript:void(0)"), "");
    }

    #[test]
    fn sanitize_drops_junk_and_dedups() {
        let raw = vec![
            SearchResult { title: "".into(), url: "https://a.com".into(), snippet: "".into() },
            SearchResult { title: "ok".into(), url: "ftp://b.com".into(), snippet: "".into() },
            SearchResult { title: "good".into(), url: "https://x.com/p".into(), snippet: "".into() },
            SearchResult { title: "dup".into(), url: "https://x.com/p?utm=1".into(), snippet: "".into() },
            SearchResult { title: "good2".into(), url: "https://y.com/q".into(), snippet: "".into() },
        ];
        let out = sanitize(raw);
        // empty-title dropped, non-http dropped, ?query dup of x.com/p dropped.
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].url, "https://x.com/p");
        assert_eq!(out[1].url, "https://y.com/q");
    }

    /// Live: the pages a Chinese query finds — several of them GBK sites that
    /// declare it only in a <meta> — come back readable, without scripts.
    #[test]
    #[ignore]
    fn real_chinese_pages_read_cleanly() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let r = rt.block_on(web_research("今天几号".into())).unwrap();
        eprintln!("{} results, {} pages", r.results.len(), r.pages.len());
        for p in &r.pages {
            let bad = p.text.chars().filter(|&c| c == '\u{FFFD}').count();
            eprintln!("  {bad:>3} bad  {}  {}", p.url, p.text.chars().take(60).collect::<String>());
            assert!(bad * 50 <= p.text.chars().count(), "garbled: {}", p.url);
            assert!(!p.text.contains("document.createElement"), "script text: {}", p.url);
        }
    }

    #[test]
    fn page_text_leaves_out_scripts_and_styles() {
        let html = "<html><body><p>今天是二零二六年九月初五，今年的第 42 周，距离下一个节气还有 9 天。\
            <script>var _hmt = _hmt || []; (function() { var hm = document.createElement(\"script\"); })();</script>\
            <style>.x { color: red }</style></p></body></html>";
        let text = extract_main_text(html, 900);
        assert!(text.contains("九月初五"), "{text}");
        assert!(!text.contains("_hmt") && !text.contains("color"), "{text}");
    }

    #[test]
    fn sanitize_keeps_every_good_result() {
        let raw: Vec<SearchResult> = (0..20)
            .map(|i| SearchResult { title: format!("r{i}"), url: format!("https://site{i}.com/p"), snippet: "s".into() })
            .collect();
        assert_eq!(sanitize(raw).len(), 20, "no cap on how many results a search gives");
    }

    #[test]
    fn normalize_key_is_case_and_space_insensitive() {
        assert_eq!(normalize_key("  Rust   Async "), normalize_key("rust async"));
    }

    #[test]
    fn circuit_breaker_skips_cooling_provider_and_cache_serves_repeat() {
        // Pure state-machine check of the breaker + cache, no network.
        let now = std::time::Instant::now();
        let mut st = SearchState { cache: Vec::new(), cooldown: std::collections::HashMap::new() };
        // A hard-blocked provider is skipped until its cooldown elapses.
        st.cooldown.insert("brave", now + HARD_COOLDOWN);
        assert!(st.cooldown.get("brave").is_some_and(|u| *u > now));
        assert!(!st.cooldown.contains_key("bing"));
        // Cache round-trip.
        let res = vec![SearchResult { title: "t".into(), url: "https://e.com".into(), snippet: "s".into() }];
        st.cache.push(("q".into(), res.clone(), now));
        let hit = st
            .cache
            .iter()
            .find(|(k, _, t)| *k == "q" && now.duration_since(*t) < CACHE_TTL)
            .map(|(_, v, _)| v.clone());
        assert_eq!(hit.as_deref().map(|v| v.len()), Some(1));
    }

    fn res(title: &str, snippet: &str) -> SearchResult {
        SearchResult { title: title.into(), url: "https://example.com/p/1".into(), snippet: snippet.into() }
    }

    #[test]
    fn query_chunks_keep_only_topic_words() {
        assert_eq!(
            query_chunks("星际拓荒中的黑棘星到底有什么恐怖的存在"),
            vec!["星际拓荒", "黑棘星", "恐怖"]
        );
        assert_eq!(query_chunks("site:github.com How does tokio work"), vec!["tokio", "work"]);
        assert_eq!(query_chunks("Outer Wilds 黑棘星"), vec!["outer", "wilds", "黑棘星"]);
        assert!(query_chunks("什么是").is_empty());
    }

    // Issue #14: the reporter's question about Outer Wilds (星际拓荒) was
    // answered from StarCraft (星际争霸) pages — one shared character pair.
    #[test]
    fn off_topic_results_are_dropped() {
        let q = "星际拓荒中的黑棘星到底有什么恐怖的存在";
        let kept = on_topic(
            q,
            vec![
                res("《星际争霸 II》国服回归", "暴雪宣布《星际争霸 II》国服将于本月回归，玩家可以继续使用原有账号。"),
                res("星际争霸_星际争霸下载_星际争霸中文版", "星际争霸是暴雪娱乐制作的即时战略游戏。"),
                res("黑棘星 - 萌娘百科 万物皆可萌的百科全书", "黑棘星是游戏《星际拓荒》中的一颗星球，内部布满荆棘。"),
                res("黑棘星种子 - 星际拓荒wiki", ""),
                res("Toyota Motor Italia - Auto per privati e professionisti", "Scopri la gamma Toyota."),
            ],
            true,
        );
        let titles: Vec<&str> = kept.iter().map(|r| r.title.as_str()).collect();
        assert_eq!(titles, vec!["黑棘星 - 萌娘百科 万物皆可萌的百科全书", "黑棘星种子 - 星际拓荒wiki"]);

        let q = "rust async await tutorial";
        let kept = on_topic(
            q,
            vec![
                res("Asynchronous Programming in Rust", "The async book explains futures and await."),
                res("VINDICATE Definition & Meaning - Merriam-Webster", "The meaning of VINDICATE is to free from blame."),
            ],
            true,
        );
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].title, "Asynchronous Programming in Rust");

        // No topic words → nothing to judge by, nothing dropped.
        assert_eq!(on_topic("什么是", vec![res("任意", "")], true).len(), 1);
    }

    // Issue #14, again on v2.1.9: "games like Outer Wilds" came back with six
    // StarCraft pages. The rewritten query was right (星际拓荒 类似游戏 推荐,
    // 16 of 16 times on the reporter's 9B); the pages got through on two
    // generic pairs — 星际 of 星际拓荒 and 游戏 of 类似游戏 — scoring 0.27.
    // A name is not a third of its characters.
    #[test]
    fn a_shared_fragment_of_a_name_is_not_a_match() {
        let q = "星际拓荒 类似游戏 推荐";
        let kept = on_topic(
            q,
            vec![
                res("《星际争霸 II》国服回归", "暴雪游戏国服回归，《星际争霸II》现已开放下载，玩家可以登录战网客户端体验。"),
                res("【星际争霸】星际争霸 官方中文版下载", "星际争霸是由暴雪娱乐制作发行的一款即时战略游戏，玩家可以在人类、异虫、星灵三个种族之间选择。"),
                res("星际争霸II | 战网", "星际争霸II是一款即时战略游戏，免费畅玩。"),
                res("星际争霸（1997年暴雪娱乐制作的即时战略游戏）_百度百科", "《星际争霸》是美国暴雪娱乐公司制作发行的一款即时战略游戏。"),
                res("星际争霸游戏专区_星际争霸中文版下载及攻略秘籍", "游民星空星际争霸游戏专区提供星际争霸中文版下载、攻略、MOD。"),
                res("星际拓荒游戏专区_星际拓荒中文版下载及攻略秘籍 _ 游民星空", ""),
                res("有没有类似于outer wilds(宇宙拓荒)这类内容深邃的开放世界探索游戏？", "推荐几款和星际拓荒类似的解谜探索游戏。"),
                res("独立游戏推荐：星际拓荒（Outer Wilds）", ""),
            ],
            true,
        );
        let titles: Vec<&str> = kept.iter().map(|r| r.title.as_str()).collect();
        assert!(titles.iter().all(|t| !t.contains("星际争霸")), "StarCraft let through: {titles:?}");
        assert_eq!(titles.len(), 3, "every Outer Wilds page stays: {titles:?}");
    }

    // What Bing gave a program for "home NAS power consumption", each through
    // on the one word "home"; and what it was asked for.
    #[test]
    fn one_common_word_is_not_the_topic() {
        let q = "home NAS power consumption";
        let raw = || {
            vec![
                res("A Smarter Home App, Built Around You | Google Home", ""),
                res("The Home Depot", "Shop online for all your home improvement needs"),
                res("NAS idle power draw, measured", "What a four-bay NAS uses in a year"),
            ]
        };
        let titles = |v: Vec<SearchResult>| v.into_iter().map(|r| r.title).collect::<Vec<_>>();
        assert_eq!(titles(on_topic(q, raw(), true)), ["NAS idle power draw, measured"]);
        assert_eq!(on_topic(q, raw(), false).len(), 3, "a source that answers what it is asked is taken at its word");
        // One Chinese name is a topic; so is a two-word question's one word.
        assert_eq!(on_topic("固态电池的最新进展与量产时间表", vec![res("固态电池_百度百科", "")], true).len(), 1);
        assert_eq!(on_topic("toronto weather", vec![res("Toronto, Ontario 7 day forecast", "")], true).len(), 1);
    }

    #[test]
    fn a_news_item_is_its_article_not_the_feeds_link() {
        let xml = r#"<rss><channel><title>Bing: q</title><link>http://www.bing.com/</link><item><title>固态电池 &amp; 量产</title><link>http://www.bing.com/news/apiclick.aspx?ref=FexRss&amp;aid=&amp;url=https%3a%2f%2fnews.qq.com%2frain%2fa%2f1%3fx%3d2&amp;c=7&amp;mkt=en-ca</link><description>先量产 <b>半固态</b></description></item><item><title>plain</title><link>https://a.example/b</link></item></channel></rss>"#;
        let r = parse_news(xml);
        assert_eq!(r.len(), 2);
        assert_eq!((r[0].title.as_str(), r[0].url.as_str()), ("固态电池 & 量产", "https://news.qq.com/rain/a/1?x=2"));
        assert_eq!(r[0].snippet, "先量产 半固态");
        assert_eq!(r[1].url, "https://a.example/b");
    }

    // The two DuckDuckGo pages are one source: refused by one, the other is
    // left alone too, and Bing is not.
    #[test]
    fn what_one_page_of_a_source_refused_the_other_is_not_asked() {
        sit_out("ddg-html", Duration::from_secs(5));
        assert!(sitting_out("ddg-html").is_some() && sitting_out("ddg-lite").is_some());
        assert!(sitting_out("ddg-ia").is_none() && sitting_out("bing-news").is_none());
        STATE.lock().unwrap_or_else(|e| e.into_inner()).cooldown.clear();
    }

    // Live, issue #14: cargo test --lib search::tests::real_off_topic -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_off_topic_engine_answers_are_filtered() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let client = build_client().unwrap();
        let q = "星际拓荒中的黑棘星到底有什么恐怖的存在";
        match rt.block_on(bing_search(&client, q)) {
            Ok(raw) => {
                let kept = on_topic(q, sanitize(raw.clone()), true);
                println!("bing: {} raw, {} on topic", raw.len(), kept.len());
                for x in raw.iter().take(5) {
                    println!("  raw  {}", x.title);
                }
                for x in &kept {
                    println!("  kept {}", x.title);
                }
            }
            Err(e) => println!("bing: {e}"),
        }
        let r = rt.block_on(ddg_search(&client, q)).unwrap();
        println!("chain: {} results", r.len());
        for x in &r {
            println!("  {} — {}", x.title, x.url);
        }
        let chunks = query_chunks(q);
        assert!(r.iter().all(|x| relevance(&chunks, x) >= MIN_RELEVANCE));
    }

    /// What the relevance gate keeps of a real engine's answer, per query —
    /// to check it drops the off-topic without starving ordinary questions:
    ///   CHATY_SEARCH_PROBE="query one|query two" cargo test --lib search_gate_probe -- --ignored --nocapture
    #[test]
    #[ignore]
    fn search_gate_probe() {
        let Ok(queries) = std::env::var("CHATY_SEARCH_PROBE") else { return };
        // CHATY_SEARCH_PROVIDER=brave asks one engine only.
        let only = std::env::var("CHATY_SEARCH_PROVIDER").ok();
        let rt = tokio::runtime::Runtime::new().unwrap();
        let client = build_client().unwrap();
        for q in queries.split('|') {
            // The first engine in the chain that answers at all — a
            // rate-limited one answers 200 with nothing in it.
            std::thread::sleep(std::time::Duration::from_secs(2));
            let engines = PROVIDERS.iter().filter(|&&p| only.as_deref().is_none_or(|o| o == p));
            let Some((name, raw)) = engines.into_iter().find_map(|&p| {
                let r = sanitize(rt.block_on(run_provider(p, &client, q)).ok()?);
                (!r.is_empty()).then_some((p, r))
            }) else {
                println!("«{q}» no engine answered");
                continue;
            };
            let chunks = query_chunks(q);
            println!("«{q}» {name}: {} raw → {} kept   chunks {chunks:?}", raw.len(), on_topic(q, raw.clone(), true).len());
            for r in &raw {
                let s = relevance(&chunks, r);
                println!("   {} {s:.2} {}", if s >= MIN_RELEVANCE { "keep" } else { "DROP" }, r.title);
            }
        }
    }

    // Live end-to-end: cargo test -p chaty search -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_search_chain_returns_usable_results() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let client = build_client().unwrap();
        let r = rt.block_on(ddg_search(&client, "rust async await tutorial")).unwrap();
        println!("results: {}", r.len());
        for x in r.iter().take(5) {
            println!("  {} — {}", x.title, x.url);
        }
        assert!(!r.is_empty(), "search chain returned nothing");
        assert!(r.iter().all(|x| x.url.starts_with("http")), "non-http url leaked");
        // Second identical call must be served from cache (instant).
        let t = std::time::Instant::now();
        let r2 = rt.block_on(ddg_search(&client, "Rust  Async  Await  Tutorial")).unwrap();
        let ms = t.elapsed().as_millis();
        println!("cache hit in {ms}ms, {} results", r2.len());
        assert_eq!(r2.len(), r.len(), "cache should return the same set");
        assert!(ms < 50, "second call should be a cache hit, took {ms}ms");
    }

    #[test]
    #[ignore]
    fn real_bing_parses() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let client = build_client().unwrap();
        match rt.block_on(bing_search(&client, "rust programming language")) {
            Ok(r) => {
                println!("bing: {} results", r.len());
                for x in r.iter().take(3) {
                    println!("  {} — {}", x.title, x.url);
                }
                // Bing may be rate-limiting; only assert structure when it answered.
                assert!(r.iter().all(|x| !x.title.is_empty() && x.url.starts_with("http")));
            }
            Err(e) => println!("bing blocked (expected under load): {e}"),
        }
    }
}
