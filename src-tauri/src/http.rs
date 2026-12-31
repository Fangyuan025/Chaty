//! The crate's HTTP identities and client factory.
//!
//! Before this module the same Safari user-agent string was pasted in three
//! files, four `const UA` declarations disagreed on what "UA" meant, and
//! `reqwest::Client::builder()` appeared at 29 call sites — several of them
//! rebuilding a client (and its connection pool) on every single request.
//!
//! Two identities exist ON PURPOSE and must not be merged:
//!
//! * [`BROWSER_UA`] — for fetching public web pages that gate or degrade
//!   content for non-browser agents (search results, article extraction).
//!   Sites serve a different document to `curl/1.0`; presenting a normal
//!   browser is what makes the extractor work at all.
//! * A branded UA (`"Chaty model downloader"`, `"Chaty-Updater"`, …) — for
//!   talking to APIs that WANT to know who is calling: Hugging Face, GitHub
//!   releases, our own endpoints. Rate limits and abuse handling there are
//!   per-client, so identifying honestly is the correct behavior.
//!
//! Picking the wrong one is a real bug in both directions, so each caller
//! still names its identity explicitly — the sharing is of the string and the
//! builder, never of the decision.

use std::time::Duration;

/// Safari on macOS. For public pages that serve non-browsers a worse document.
pub const BROWSER_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4.1 Safari/605.1.15";

/// Build a client with an explicit identity and timeout.
pub fn client(ua: &str, timeout: Duration) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(ua)
        .timeout(timeout)
        .build()
        .map_err(|e| e.to_string())
}

/// Seconds-flavored shorthand for the common case.
pub fn client_secs(ua: &str, secs: u64) -> Result<reqwest::Client, String> {
    client(ua, Duration::from_secs(secs))
}

/// Client for STREAMING downloads (model files, installers, embedders):
/// bounded connect + a between-chunks read timeout, and deliberately NO
/// whole-request timeout — a 20 GB model on a modest line is not an error,
/// but a CDN that goes silent for a minute is. Before this factory the
/// download clients had no timeout at all, and a stalled connection looked
/// like "download stuck at 43%" forever with no way out but a restart.
pub fn download_client(ua: &str) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(ua)
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())
}

/// A web page's text, in its own character set (see `textenc`). reqwest is
/// built here without its `charset` feature, so `Response::text()` reads
/// every page as UTF-8.
pub async fn page_text(resp: reqwest::Response) -> Result<String, String> {
    let header = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(crate::textenc::charset_param)
        .map(str::to_string);
    let bytes = body(resp).await?;
    Ok(crate::textenc::decode_page(&bytes, header.as_deref()))
}

/// The most a page may unpack to: text is well under it, and a few kilobytes
/// can be made to unpack to anything.
const UNPACKED_MAX: u64 = 40 << 20;

/// A response's bytes, unpacked where they came packed. The client here does
/// not do it (its `gzip` feature would be on for every download too, which
/// are measured and gone on with by their packed length); some sites pack a
/// page whether that was asked for or not, and one read as noise.
pub async fn body(resp: reqwest::Response) -> Result<Vec<u8>, String> {
    let packed = resp
        .headers()
        .get(reqwest::header::CONTENT_ENCODING)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "gzip" | "x-gzip"));
    let bytes = resp.bytes().await.map_err(|e| e.to_string())?;
    if !packed {
        return Ok(bytes.to_vec());
    }
    unpacked(&bytes, UNPACKED_MAX).map_err(|e| e.to_string())
}

fn unpacked(bytes: &[u8], max: u64) -> std::io::Result<Vec<u8>> {
    use std::io::Read;
    let mut out = Vec::with_capacity(bytes.len() * 4);
    let read = flate2::read::MultiGzDecoder::new(bytes).take(max).read_to_end(&mut out);
    // One cut short is as good as it goes, like a page that is.
    match read {
        Err(e) if out.is_empty() => Err(e),
        _ => Ok(out),
    }
}

/// Bring `url` to `dest`, telling `progress` (bytes so far, total when the
/// server says) a few times a second, and going on where the connection breaks
/// (fetch.rs). A body that stops short of the length it was announced with is
/// refused, and nothing is left of one that failed.
pub async fn download_to(
    ua: &str,
    url: &str,
    dest: &std::path::Path,
    progress: impl Fn(u64, Option<u64>) + Send,
) -> Result<(), String> {
    use crate::fetch::Said;
    let client = download_client(ua)?;
    let never = std::sync::atomic::AtomicBool::new(false);
    crate::fetch::fetch(&client, url, dest, &never, &mut move |s| {
        if let Said::At { done, total } = s {
            progress(done, (total > 0).then_some(total));
        }
    })
    .await
    .map(|_| ())
    .map_err(|h| {
        crate::fetch::drop_part(dest);
        h.words()
    })
}


#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn a_packed_page_is_unpacked_up_to_a_limit() {
        let mut z = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        z.write_all("固态电池 ".repeat(1000).as_bytes()).unwrap();
        let packed = z.finish().unwrap();
        assert_eq!(unpacked(&packed, 1 << 20).unwrap().len(), "固态电池 ".len() * 1000);
        assert_eq!(unpacked(&packed, 100).unwrap().len(), 100);
        let cut = unpacked(&packed[..packed.len() - 10], 1 << 20).unwrap();
        assert!(cut.starts_with("固态电池".as_bytes()));
        assert!(unpacked(b"<html>not packed</html>", 100).is_err());
    }
}
