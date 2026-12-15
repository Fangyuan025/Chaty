//! llama.cpp's own account of what went wrong.
//!
//! Its log used to be voided wholesale, so a model it refused came back as a
//! null pointer and the reason had to be guessed from the file's header — and
//! was guessed wrong: a file whose weights use a quantization type this build
//! does not have was reported as "does not know the architecture qwen35", an
//! architecture this build knows perfectly well (issue #20). Warnings and
//! errors are kept now, in a small ring; info and debug lines are still
//! dropped, and everything is echoed to stderr under `CHATY_LLAMA_LOG=1`.

use std::collections::VecDeque;
use std::ffi::{c_char, c_void, CStr};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use crate::agent::tr;

const KEEP: usize = 64;

struct Ring {
    lines: VecDeque<(u64, String)>,
    next: u64,
    /// The message being written is one we keep — a `CONT` piece belongs to
    /// whatever came before it, dropped or kept.
    keeping: bool,
}

static RING: Mutex<Ring> = Mutex::new(Ring { lines: VecDeque::new(), next: 0, keeping: false });
static ECHO: AtomicBool = AtomicBool::new(false);

fn record(level: llama_cpp_sys_2::ggml_log_level, piece: &str) {
    let Ok(mut r) = RING.lock() else { return };
    if level == llama_cpp_sys_2::GGML_LOG_LEVEL_CONT {
        if r.keeping {
            if let Some((_, last)) = r.lines.back_mut() {
                last.push_str(piece.trim_end_matches('\n'));
            }
        }
        return;
    }
    r.keeping =
        level == llama_cpp_sys_2::GGML_LOG_LEVEL_WARN || level == llama_cpp_sys_2::GGML_LOG_LEVEL_ERROR;
    if !r.keeping {
        return;
    }
    let seq = r.next;
    r.next += 1;
    r.lines.push_back((seq, piece.trim_end_matches('\n').to_string()));
    while r.lines.len() > KEEP {
        r.lines.pop_front();
    }
}

unsafe extern "C" fn capture(
    level: llama_cpp_sys_2::ggml_log_level,
    text: *const c_char,
    _user: *mut c_void,
) {
    if text.is_null() {
        return;
    }
    // SAFETY: llama.cpp hands a NUL-terminated string that lives for the call.
    let piece = unsafe { CStr::from_ptr(text) }.to_string_lossy();
    if ECHO.load(Ordering::Relaxed) {
        eprint!("{piece}");
    }
    record(level, &piece);
}

/// Route llama.cpp's (and ggml's, and the vision projector's) log through
/// the ring. Replaces `LlamaBackend::void_logs`.
pub fn install() {
    ECHO.store(std::env::var("CHATY_LLAMA_LOG").as_deref() == Ok("1"), Ordering::Relaxed);
    // SAFETY: a plain C callback with no user data; llama_log_set also points
    // ggml's logger at it. mtmd keeps a logger of its own, which otherwise
    // writes every tensor of an mmproj to stderr as it loads.
    unsafe {
        llama_cpp_sys_2::llama_log_set(Some(capture), std::ptr::null_mut());
        llama_cpp_sys_2::mtmd_log_set(Some(capture), std::ptr::null_mut());
    }
}

/// Where the log stands now — pass it to [`since`] after the call to learn
/// what that call said.
pub fn mark() -> u64 {
    RING.lock().map(|r| r.next).unwrap_or(0)
}

/// The warnings and errors logged since `mark`, oldest first.
pub fn since(mark: u64) -> Vec<String> {
    RING.lock()
        .map(|r| r.lines.iter().filter(|(s, _)| *s >= mark).map(|(_, l)| l.clone()).collect())
        .unwrap_or_default()
}

/// The architecture llama.cpp said it does not know, when that is why it
/// refused the model.
pub fn unknown_architecture(said: &[String]) -> Option<String> {
    said.iter().find_map(|line| {
        let rest = line.split("unknown model architecture: '").nth(1)?;
        Some(rest.split('\'').next().unwrap_or(rest).to_string())
    })
}

/// The number of a tensor type this llama.cpp does not have, when that is why
/// it refused the model. Past the last type it says the number is invalid; a
/// number in the gap below one numbered far on (PTQ1_0 is 143, the types before
/// it end at 43) has no name and no block size, and it says the row is not a
/// multiple of a block size of 0.
fn unsupported_type(line: &str) -> Option<String> {
    let digits = |s: &str| s.chars().take_while(|c| c.is_ascii_digit()).collect::<String>();
    if let Some(rest) = line.split("has invalid ggml type ").nth(1) {
        return Some(digits(rest)).filter(|n| !n.is_empty());
    }
    if line.contains("not a multiple of block size (0)") {
        let rest = line.split("' of type ").nth(1)?;
        return Some(digits(rest)).filter(|n| !n.is_empty());
    }
    None
}

/// Turn what llama.cpp said while refusing a model into something a person can
/// act on. The two refusals that have a clear remedy are named; anything else
/// is passed on in llama.cpp's own words rather than guessed at.
pub fn explain_refusal(said: &[String]) -> Option<String> {
    for line in said {
        if let Some(arch) = unknown_architecture(std::slice::from_ref(line)) {
            return Some(trf!(
                "这个 llama.cpp 版本还不认识模型架构 \"{arch}\"。llama.cpp 支持它之后,Chaty 的引擎更新(设置 → 运行时)会把支持带来;在 Mac 上,这个模型的 MLX 版本可以先用。",
                "this llama.cpp build does not know the model architecture \"{arch}\" yet. Once llama.cpp supports it, Chaty's engine updates bring that in (Settings → Runtimes); on a Mac, an MLX build of the same model may work in the meantime."
            ));
        }
        if let Some(n) = unsupported_type(line) {
            return Some(trf!(
                "模型的权重用了这个 llama.cpp 不支持的量化类型(编号 {n})。这通常是某个 llama.cpp 分支专用的格式——比如一些三值/1-bit 量化的定制版本——只能用那个分支运行。换一个标准量化(如 Q4_K_M、Q8_0)的 GGUF 就可以。",
                "the model's weights use a quantization type this llama.cpp does not support (type {n}). That is usually a format specific to one llama.cpp fork — some ternary or 1-bit builds are — and only that fork can run it. A GGUF in a standard quantization (Q4_K_M, Q8_0, …) will load."
            ));
        }
    }
    // Nothing we recognise: llama.cpp's own last word, which is still better
    // than a null pointer or a guess.
    let last: Vec<&String> = said.iter().rev().take(2).collect::<Vec<_>>().into_iter().rev().collect();
    if last.is_empty() {
        return None;
    }
    let words = last.iter().map(|l| l.trim()).collect::<Vec<_>>().join(" / ");
    Some(format!("{}{words}", tr("llama.cpp 报告:", "llama.cpp says: ")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_refusal_is_explained_from_what_llama_cpp_said() {
        let said: Vec<String> = vec!["llama_model_load: error loading model: error loading model architecture: unknown model architecture: 'glimmer9'".into()];
        assert_eq!(unknown_architecture(&said).as_deref(), Some("glimmer9"));
        assert_eq!(unknown_architecture(&["llama_model_load: error: something new went wrong".into()]), None);
        let arch = explain_refusal(&said).unwrap();
        assert!(arch.contains("glimmer9"), "{arch}");

        // Issue #20: an unsupported quant type, NOT an unknown architecture.
        let quant = explain_refusal(&["gguf_init_from_file_impl: tensor 'blk.0.attn_q.weight' has invalid ggml type 57. should be in [0, 43)".into()]).unwrap();
        assert!(quant.contains("57"), "{quant}");
        assert!(!quant.contains("架构") && !quant.contains("architecture"), "{quant}");
        // A number in the gap below PTQ1_0 (143): no name, block size 0.
        let gap = explain_refusal(&["gguf_init_from_reader: tensor 'blk.0.attn_q.weight' of type 57 ((null)) has 32 elements per row, not a multiple of block size (0)".into()]).unwrap();
        assert!(gap.contains("57") && !gap.contains("llama.cpp 报告") && !gap.contains("llama.cpp says"), "{gap}");
        // A type it has, in a row that does not divide: not called unsupported.
        let odd = explain_refusal(&["gguf_init_from_reader: tensor 'x' of type 12 (q4_K) has 100 elements per row, not a multiple of block size (256)".into()]).unwrap();
        assert!(odd.contains("block size (256)"), "{odd}");

        // Anything else is passed on as said, not guessed at.
        let other = explain_refusal(&["llama_model_load: error: something new went wrong".into()]).unwrap();
        assert!(other.contains("something new went wrong"), "{other}");
        assert!(explain_refusal(&[]).is_none());
    }

    #[test]
    fn continuation_pieces_join_the_line_they_continue() {
        let start = mark();
        record(llama_cpp_sys_2::GGML_LOG_LEVEL_INFO, "loading tensors\n");
        record(llama_cpp_sys_2::GGML_LOG_LEVEL_CONT, " ...ignored with its info line\n");
        record(llama_cpp_sys_2::GGML_LOG_LEVEL_ERROR, "load failed:");
        record(llama_cpp_sys_2::GGML_LOG_LEVEL_CONT, " bad tensor\n");
        assert_eq!(since(start), vec!["load failed: bad tensor".to_string()]);
    }
}
