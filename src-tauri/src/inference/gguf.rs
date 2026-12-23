//! Reading a GGUF's header — its metadata keys and its tensor table — without
//! loading the model.
//!
//! Three callers need to look inside a file before (or instead of) handing it
//! to llama.cpp: the load-failure diagnosis, which explains a file the loader
//! refused, and the image- and music-model probes, which recognise a diffusion
//! model or an audio.cpp model that llama.cpp was never going to load.
//! Diffusion GGUFs are the reason the tensor table is read at all: the ones in
//! circulation often carry no metadata keys whatsoever, and their tensor names
//! are the only thing that says what they are.

use std::io::Read;

fn take<R: Read>(r: &mut R, n: usize) -> Option<Vec<u8>> {
    let mut b = vec![0u8; n];
    r.read_exact(&mut b).ok()?;
    Some(b)
}
fn u32le<R: Read>(r: &mut R) -> Option<u32> {
    Some(u32::from_le_bytes(take(r, 4)?.try_into().ok()?))
}
fn u64le<R: Read>(r: &mut R) -> Option<u64> {
    Some(u64::from_le_bytes(take(r, 8)?.try_into().ok()?))
}
fn string<R: Read>(r: &mut R) -> Option<String> {
    let n = u64le(r)?;
    // A length this large is a malformed file, not a long key.
    if n > 1 << 20 {
        return None;
    }
    String::from_utf8(take(r, n as usize)?).ok()
}
/// Read past `n` bytes without keeping them. False at the end of the input:
/// a length no file backs is a malformed header, found without allocating it.
fn skip_bytes<R: Read>(r: &mut R, n: u64) -> Option<()> {
    let skipped = std::io::copy(&mut r.by_ref().take(n), &mut std::io::sink()).ok()?;
    (skipped == n).then_some(())
}
/// The size of one element of a fixed-size metadata type.
fn fixed_size(t: u32) -> Option<u64> {
    match t {
        0 | 1 | 7 => Some(1),
        2 | 3 => Some(2),
        4..=6 => Some(4),
        10..=12 => Some(8),
        _ => None,
    }
}
/// Read past a value without keeping it.
///
/// Arrays of numbers are skipped as one run of bytes, however long: audio.cpp
/// packs a model's config and license files into a byte array in its header
/// (Stable Audio 3's is 40 MB), and one element at a time — or a cap on the
/// count — made a good file read as a broken one.
fn skip_value<R: Read>(r: &mut R, t: u32) -> Option<()> {
    if let Some(size) = fixed_size(t) {
        return skip_bytes(r, size);
    }
    match t {
        8 => {
            let n = u64le(r)?;
            skip_bytes(r, n)
        }
        9 => {
            let et = u32le(r)?;
            let n = u64le(r)?;
            if let Some(size) = fixed_size(et) {
                return skip_bytes(r, n.checked_mul(size)?);
            }
            if n > 8_000_000 {
                return None;
            }
            for _ in 0..n {
                skip_value(r, et)?;
            }
            Some(())
        }
        _ => None,
    }
}

/// The integer and boolean arrays among `wanted` (full key names), read from a
/// GGUF's metadata as `[a, b, …]` with booleans as 0 and 1 — llama.cpp's own
/// metadata accessor leaves every array out. The read stops at the first
/// `tokenizer.*` key: a model's parameters come before its vocabulary.
pub fn read_number_arrays(
    path: &std::path::Path,
    wanted: &[String],
) -> std::collections::HashMap<String, String> {
    let mut out = std::collections::HashMap::new();
    let Ok(f) = std::fs::File::open(path) else { return out };
    let mut r = std::io::BufReader::with_capacity(1 << 16, f);
    let _ = (|| -> Option<()> {
        if take(&mut r, 4)? != b"GGUF" {
            return None;
        }
        let _version = u32le(&mut r)?;
        let _n_tensors = u64le(&mut r)?;
        let n_kv = u64le(&mut r)?;
        for _ in 0..n_kv.min(100_000) {
            if out.len() == wanted.len() {
                break;
            }
            let key = string(&mut r)?;
            if key.starts_with("tokenizer.") {
                break;
            }
            let t = u32le(&mut r)?;
            if t != 9 || !wanted.contains(&key) {
                skip_value(&mut r, t)?;
                continue;
            }
            let et = u32le(&mut r)?;
            let n = u64le(&mut r)?;
            let Some(size) = fixed_size(et).filter(|_| n <= 4096 && !matches!(et, 6 | 12)) else {
                // Not a short list of integers: not one of ours.
                skip_bytes(&mut r, n.checked_mul(fixed_size(et).unwrap_or(0))?)?;
                continue;
            };
            let mut items = Vec::with_capacity(n as usize);
            for _ in 0..n {
                let b = take(&mut r, size as usize)?;
                let v: i64 = match et {
                    0 | 7 => b[0] as i64,
                    1 => b[0] as i8 as i64,
                    2 => u16::from_le_bytes([b[0], b[1]]) as i64,
                    3 => i16::from_le_bytes([b[0], b[1]]) as i64,
                    4 => u32::from_le_bytes(b[..4].try_into().ok()?) as i64,
                    5 => i32::from_le_bytes(b[..4].try_into().ok()?) as i64,
                    10 => u64::from_le_bytes(b[..8].try_into().ok()?) as i64,
                    _ => i64::from_le_bytes(b[..8].try_into().ok()?),
                };
                items.push(v.to_string());
            }
            out.insert(key, format!("[{}]", items.join(", ")));
        }
        Some(())
    })();
    out
}

/// One entry of the tensor table.
#[derive(Debug, Clone)]
pub struct Tensor {
    pub name: String,
    pub dims: Vec<u64>,
}

/// What a GGUF says about itself before its weights begin.
#[derive(Debug, Default)]
pub struct Header {
    /// `general.architecture`, when present and a string.
    pub arch: Option<String>,
    /// `general.name`, when present and a string: the same for every
    /// quantization of one model.
    pub name: Option<String>,
    /// Every metadata key read, in file order.
    pub keys: Vec<String>,
    /// The tensor table — empty unless it was asked for, and never read when
    /// the metadata already showed a tokenizer (see [`read_header`]).
    pub tensors: Vec<Tensor>,
    /// The file carries `tokenizer.*` metadata: a language model's GGUF.
    pub has_tokenizer: bool,
    /// audio.cpp's GGUFs (`general.architecture = audiocpp`) name the model
    /// family they belong to (`audiocpp.model_spec.family`, e.g. "yue2") —
    /// absent from a component file such as a VAE — and their weight type
    /// (`audiocpp.weight_type`, e.g. "q4_0").
    pub audiocpp_family: Option<String>,
    pub audiocpp_weight_type: Option<String>,
    /// `{arch}.block_count` and `{arch}.nextn_predict_layers`: the layers,
    /// the last `nextn` of them multi-token-prediction heads (Qwen3.5,
    /// Qwen4, GLM-4.5).
    pub block_count: Option<u64>,
    pub nextn_layers: Option<u64>,
    /// `tokenizer.chat_template`, when the read went past the tokenizer.
    pub chat_template: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum HeaderError {
    /// The file does not start with the GGUF magic.
    NotGguf,
    /// It does, but what follows could not be read.
    Malformed,
}

/// Read a GGUF header.
///
/// `tensors` also reads the tensor table. `stop_at_tokenizer` ends the read at
/// the first `tokenizer.*` key: a file that has one is a language model, and
/// the vocabulary arrays that follow are the largest part of any header — the
/// question "is this an image model" is answered without reading them.
pub fn read_header<R: Read>(
    mut r: R,
    tensors: bool,
    stop_at_tokenizer: bool,
) -> Result<Header, HeaderError> {
    use HeaderError::Malformed;
    let magic = take(&mut r, 4).ok_or(Malformed)?;
    if magic != b"GGUF" {
        return Err(HeaderError::NotGguf);
    }
    let _version = u32le(&mut r).ok_or(Malformed)?;
    let n_tensors = u64le(&mut r).ok_or(Malformed)?;
    let n_kv = u64le(&mut r).ok_or(Malformed)?;
    if n_kv > 100_000 || n_tensors > 1_000_000 {
        return Err(Malformed);
    }

    let mut h = Header::default();
    for _ in 0..n_kv {
        let key = string(&mut r).ok_or(Malformed)?;
        let t = u32le(&mut r).ok_or(Malformed)?;
        if key.starts_with("tokenizer.") {
            h.has_tokenizer = true;
            if stop_at_tokenizer {
                h.keys.push(key);
                return Ok(h);
            }
        }
        if key == "general.architecture" && t == 8 {
            h.arch = string(&mut r);
        } else if key == "general.name" && t == 8 {
            h.name = string(&mut r);
        } else if key == "tokenizer.chat_template" && t == 8 {
            h.chat_template = string(&mut r);
        } else if key == "audiocpp.model_spec.family" && t == 8 {
            h.audiocpp_family = string(&mut r);
        } else if key == "audiocpp.weight_type" && t == 8 {
            h.audiocpp_weight_type = string(&mut r);
        } else if (key.ends_with(".block_count") || key.ends_with(".nextn_predict_layers")) && (t == 4 || t == 10) {
            let v = if t == 4 { u32le(&mut r).map(u64::from) } else { u64le(&mut r) };
            let v = v.ok_or(Malformed)?;
            if key.ends_with(".block_count") {
                h.block_count = Some(v);
            } else {
                h.nextn_layers = Some(v);
            }
        } else {
            skip_value(&mut r, t).ok_or(Malformed)?;
        }
        h.keys.push(key);
    }

    if tensors {
        h.tensors.reserve(n_tensors.min(100_000) as usize);
        for _ in 0..n_tensors {
            let name = string(&mut r).ok_or(Malformed)?;
            let n_dims = u32le(&mut r).ok_or(Malformed)?;
            if n_dims > 8 {
                return Err(Malformed);
            }
            let mut dims = Vec::with_capacity(n_dims as usize);
            for _ in 0..n_dims {
                dims.push(u64le(&mut r).ok_or(Malformed)?);
            }
            let _ggml_type = u32le(&mut r).ok_or(Malformed)?;
            let _offset = u64le(&mut r).ok_or(Malformed)?;
            h.tensors.push(Tensor { name, dims });
        }
    }
    Ok(h)
}

/// Every file of a GGUF model on disk: the file itself, or each shard of a
/// split one (`…-00001-of-00003.gguf`, named by any of its shards) —
/// llama.cpp opens the first and reads the rest with it.
pub fn model_files(path: &std::path::Path) -> Vec<std::path::PathBuf> {
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
    let stem = name.strip_suffix(".gguf").unwrap_or(name);
    // -DDDDD-of-DDDDD: ASCII, so a cut off a character boundary is not one.
    let split = (stem.len() > 15 && stem.is_char_boundary(stem.len() - 15))
        .then(|| (&stem[..stem.len() - 15], &stem[stem.len() - 15..]))
        .filter(|(_, t)| {
            let b = t.as_bytes();
            b[0] == b'-' && b[1..6].iter().all(u8::is_ascii_digit) && &t[6..10] == "-of-" && b[10..].iter().all(u8::is_ascii_digit)
        })
        .and_then(|(head, t)| Some((head, t[11..].parse::<u32>().ok()?)));
    match split {
        Some((head, n)) if n > 0 && n <= 999 => (1..=n)
            .map(|i| path.with_file_name(format!("{head}-{i:05}-of-{n:05}.gguf")))
            .filter(|p| p.is_file())
            .collect(),
        _ => vec![path.to_path_buf()],
    }
}

/// A reader that counts what is read through it.
struct Counted<R> {
    inner: R,
    n: u64,
}
impl<R: Read> Read for Counted<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let k = self.inner.read(buf)?;
        self.n += k as u64;
        Ok(k)
    }
}

/// The bytes each tensor's data takes in one GGUF file, from its tensor table:
/// a tensor runs from its offset to the next one's, the last to the end of the
/// file — so no table of ggml types is needed, and a type newer than this code
/// is measured all the same. Alignment padding counts with the tensor before it.
fn tensor_spans(path: &std::path::Path) -> Option<Vec<(String, u64)>> {
    let f = std::fs::File::open(path).ok()?;
    let file_len = f.metadata().ok()?.len();
    let mut r = Counted { inner: std::io::BufReader::with_capacity(1 << 16, f), n: 0 };
    if take(&mut r, 4)? != b"GGUF" {
        return None;
    }
    let _version = u32le(&mut r)?;
    let n_tensors = u64le(&mut r)?;
    let n_kv = u64le(&mut r)?;
    if n_kv > 100_000 || n_tensors > 1_000_000 {
        return None;
    }
    let mut alignment = 32u64;
    for _ in 0..n_kv {
        let key = string(&mut r)?;
        let t = u32le(&mut r)?;
        if key == "general.alignment" && t == 4 {
            alignment = u64::from(u32le(&mut r)?).max(1);
        } else {
            skip_value(&mut r, t)?;
        }
    }
    let mut table = Vec::with_capacity(n_tensors as usize);
    for _ in 0..n_tensors {
        let name = string(&mut r)?;
        let n_dims = u32le(&mut r)?;
        if n_dims > 8 {
            return None;
        }
        skip_bytes(&mut r, 8 * u64::from(n_dims))?;
        let _ggml_type = u32le(&mut r)?;
        let offset = u64le(&mut r)?;
        table.push((name, offset));
    }
    let data_len = file_len.checked_sub(r.n.div_ceil(alignment) * alignment)?;
    let mut starts: Vec<u64> = table.iter().map(|(_, o)| *o).collect();
    starts.sort_unstable();
    Some(
        table
            .into_iter()
            .map(|(name, at)| {
                let end = starts.get(starts.partition_point(|&s| s <= at)).copied().unwrap_or(data_len);
                (name, end.saturating_sub(at))
            })
            .collect(),
    )
}

/// The bytes of a model's per-layer embedding tables (`per_layer_token_embd`:
/// Gemma 3n's and Gemma 4's E models, Qwen4's n-gram table), over all its
/// shards. llama.cpp keeps them with the input layer — on the CPU, read
/// straight from the mapped file a row per token — never on the GPU, so they
/// are not weights a GPU or a Mac's working set has to hold: Qwen4's is 11.5 GB
/// of its 36 GB, Gemma 4 E4B's 2.2 of its 5.3.
pub fn per_layer_table_bytes(path: &std::path::Path) -> u64 {
    model_files(path)
        .iter()
        .filter_map(|p| tensor_spans(p))
        .flatten()
        .filter(|(name, _)| name.starts_with("per_layer_token_embd."))
        .map(|(_, b)| b)
        .sum()
}

/// The bytes of a GGUF model that go where its layers go: every shard (the
/// first alone is half of a split model, or less), less the per-layer tables
/// that stay on the CPU (`per_layer_table_bytes`).
pub fn layer_weight_bytes(path: &std::path::Path) -> u64 {
    let total: u64 = model_files(path).iter().filter_map(|p| std::fs::metadata(p).ok()).map(|m| m.len()).sum();
    total.saturating_sub(per_layer_table_bytes(path))
}

/// The parameters a GGUF model is known by, over all its shards: every
/// tensor's elements, less its per-layer embedding tables
/// (`per_layer_token_embd`: a lookup, not part of the count its makers give —
/// Gemma 4's E4B is "4B effective", Qwen4 35B-A3B holds 56.4B, 20.5 of them
/// its n-gram table) and its multi-token-prediction layers (the last
/// `nextn_predict_layers` blocks: a draft head beside the model, which a
/// model's count leaves out too). None when a shard's header cannot be read.
pub fn named_params(path: &std::path::Path) -> Option<u64> {
    let (mut blocks, mut nextn) = (None, None);
    let mut tensors = Vec::new();
    for p in model_files(path) {
        let h = read_header_file(&p, true, false).ok()?;
        blocks = blocks.or(h.block_count);
        nextn = nextn.or(h.nextn_layers);
        tensors.extend(h.tensors);
    }
    let draft = match (blocks, nextn) {
        (Some(b), Some(n)) if n <= b => b - n..b,
        _ => 0..0,
    };
    let in_draft = |name: &str| {
        name.strip_prefix("blk.")
            .and_then(|rest| rest.split('.').next())
            .and_then(|i| i.parse::<u64>().ok())
            .is_some_and(|i| draft.contains(&i))
    };
    Some(
        tensors
            .iter()
            .filter(|t| !t.name.starts_with("per_layer_token_embd.") && !in_draft(&t.name))
            .map(|t| t.dims.iter().product::<u64>())
            .sum(),
    )
}

/// [`read_header`] on a file, buffered.
pub fn read_header_file(
    path: &std::path::Path,
    tensors: bool,
    stop_at_tokenizer: bool,
) -> Result<Header, HeaderError> {
    let f = std::fs::File::open(path).map_err(|_| HeaderError::Malformed)?;
    read_header(std::io::BufReader::with_capacity(1 << 16, f), tensors, stop_at_tokenizer)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::io::Cursor;

    /// A minimal GGUF: string metadata, then a tensor table of 1-D F32 tensors.
    pub(crate) fn gguf_bytes(kv: &[(&str, &str)], tensors: &[(&str, &[u64])]) -> Vec<u8> {
        let mut b = Vec::new();
        b.extend_from_slice(b"GGUF");
        b.extend_from_slice(&3u32.to_le_bytes());
        b.extend_from_slice(&(tensors.len() as u64).to_le_bytes());
        b.extend_from_slice(&(kv.len() as u64).to_le_bytes());
        let s = |b: &mut Vec<u8>, v: &str| {
            b.extend_from_slice(&(v.len() as u64).to_le_bytes());
            b.extend_from_slice(v.as_bytes());
        };
        for (k, v) in kv {
            s(&mut b, k);
            b.extend_from_slice(&8u32.to_le_bytes());
            s(&mut b, v);
        }
        for (name, dims) in tensors {
            s(&mut b, name);
            b.extend_from_slice(&(dims.len() as u32).to_le_bytes());
            for d in *dims {
                b.extend_from_slice(&d.to_le_bytes());
            }
            b.extend_from_slice(&0u32.to_le_bytes());
            b.extend_from_slice(&0u64.to_le_bytes());
        }
        b
    }

    #[test]
    fn reads_metadata_and_the_tensor_table() {
        let bytes = gguf_bytes(
            &[("general.architecture", "flux")],
            &[("double_blocks.0.img_attn.qkv.weight", &[3072, 9216]), ("img_in.weight", &[64, 3072])],
        );
        let h = read_header(Cursor::new(bytes), true, true).unwrap();
        assert_eq!(h.arch.as_deref(), Some("flux"));
        assert!(!h.has_tokenizer);
        assert_eq!(h.tensors.len(), 2);
        assert_eq!(h.tensors[1].name, "img_in.weight");
        assert_eq!(h.tensors[1].dims, vec![64, 3072]);
    }

    /// A language model is recognised by its tokenizer, and the read stops
    /// there — before the vocabulary and before the tensor table.
    #[test]
    fn stops_at_the_first_tokenizer_key() {
        let bytes = gguf_bytes(
            &[("general.architecture", "qwen3"), ("tokenizer.ggml.model", "gpt2"), ("zzz", "never read")],
            &[("token_embd.weight", &[4, 4])],
        );
        let h = read_header(Cursor::new(bytes), true, true).unwrap();
        assert!(h.has_tokenizer);
        assert!(h.tensors.is_empty());
        assert_eq!(h.keys, vec!["general.architecture", "tokenizer.ggml.model"]);
    }

    /// audio.cpp's own metadata: the family of a model file, the weight type
    /// of every file.
    #[test]
    fn reads_the_audiocpp_family_and_weight_type() {
        let bytes = gguf_bytes(
            &[
                ("general.architecture", "audiocpp"),
                ("audiocpp.weight_type", "q4_0"),
                ("audiocpp.model_spec.family", "yue2"),
            ],
            &[("model_weights/lm_head.weight", &[2048, 184704])],
        );
        let h = read_header(Cursor::new(bytes), true, true).unwrap();
        assert_eq!(h.arch.as_deref(), Some("audiocpp"));
        assert_eq!(h.audiocpp_family.as_deref(), Some("yue2"));
        assert_eq!(h.audiocpp_weight_type.as_deref(), Some("q4_0"));
        assert_eq!(h.tensors.len(), 1);
    }

    /// audio.cpp embeds files in a byte array far longer than any vocabulary
    /// (Stable Audio 3: 40 MB); what follows it must still be read.
    #[test]
    fn a_huge_byte_array_is_skipped_whole() {
        let mut b = Vec::new();
        b.extend_from_slice(b"GGUF");
        b.extend_from_slice(&3u32.to_le_bytes());
        b.extend_from_slice(&0u64.to_le_bytes());
        b.extend_from_slice(&2u64.to_le_bytes());
        let s = |b: &mut Vec<u8>, v: &str| {
            b.extend_from_slice(&(v.len() as u64).to_le_bytes());
            b.extend_from_slice(v.as_bytes());
        };
        s(&mut b, "audiocpp.embedded_files.data");
        b.extend_from_slice(&9u32.to_le_bytes());
        b.extend_from_slice(&0u32.to_le_bytes());
        let n = 9_000_000u64;
        b.extend_from_slice(&n.to_le_bytes());
        b.resize(b.len() + n as usize, 7);
        s(&mut b, "general.architecture");
        b.extend_from_slice(&8u32.to_le_bytes());
        s(&mut b, "audiocpp");
        let h = read_header(Cursor::new(b.clone()), false, false).unwrap();
        assert_eq!(h.arch.as_deref(), Some("audiocpp"));
        // Cut short inside the array: malformed, not a hang or an allocation.
        b.truncate(1000);
        assert_eq!(read_header(Cursor::new(b), false, false).unwrap_err(), HeaderError::Malformed);
    }

    /// A GGUF with tensors at the given offsets and `data` bytes of tensor
    /// data after the header, aligned to 32.
    fn gguf_with_data(tensors: &[(&str, u64)], data: u64) -> Vec<u8> {
        let mut b = Vec::new();
        b.extend_from_slice(b"GGUF");
        b.extend_from_slice(&3u32.to_le_bytes());
        b.extend_from_slice(&(tensors.len() as u64).to_le_bytes());
        b.extend_from_slice(&1u64.to_le_bytes());
        let s = |b: &mut Vec<u8>, v: &str| {
            b.extend_from_slice(&(v.len() as u64).to_le_bytes());
            b.extend_from_slice(v.as_bytes());
        };
        s(&mut b, "general.architecture");
        b.extend_from_slice(&8u32.to_le_bytes());
        s(&mut b, "qwen4exp");
        for (name, offset) in tensors {
            s(&mut b, name);
            b.extend_from_slice(&1u32.to_le_bytes());
            b.extend_from_slice(&1u64.to_le_bytes());
            b.extend_from_slice(&0u32.to_le_bytes());
            b.extend_from_slice(&offset.to_le_bytes());
        }
        b.resize(b.len().div_ceil(32) * 32 + data as usize, 0);
        b
    }

    /// A model's count leaves out its per-layer tables and its MTP layers,
    /// wherever its shards put them; a model with neither is every tensor.
    #[test]
    fn a_models_count_leaves_out_its_lookup_tables_and_draft_layers() {
        let file = |kv: &[(&str, u32)], tensors: &[(&str, &[u64])]| {
            let mut b = Vec::new();
            b.extend_from_slice(b"GGUF");
            b.extend_from_slice(&3u32.to_le_bytes());
            b.extend_from_slice(&(tensors.len() as u64).to_le_bytes());
            b.extend_from_slice(&(kv.len() as u64).to_le_bytes());
            let s = |b: &mut Vec<u8>, v: &str| {
                b.extend_from_slice(&(v.len() as u64).to_le_bytes());
                b.extend_from_slice(v.as_bytes());
            };
            for (k, v) in kv {
                s(&mut b, k);
                b.extend_from_slice(&4u32.to_le_bytes());
                b.extend_from_slice(&v.to_le_bytes());
            }
            for (name, dims) in tensors {
                s(&mut b, name);
                b.extend_from_slice(&(dims.len() as u32).to_le_bytes());
                for d in *dims {
                    b.extend_from_slice(&d.to_le_bytes());
                }
                b.extend_from_slice(&0u32.to_le_bytes());
                b.extend_from_slice(&0u64.to_le_bytes());
            }
            b
        };
        let dir = std::env::temp_dir().join(format!("chaty-gguf-params-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        // Qwen4's shape: three blocks, the last an MTP layer; the n-gram
        // table alone in the second shard.
        let one = dir.join("q-00001-of-00002.gguf");
        let two = dir.join("q-00002-of-00002.gguf");
        std::fs::write(
            &one,
            file(
                &[("qwen4exp.block_count", 3), ("qwen4exp.nextn_predict_layers", 1)],
                &[("token_embd.weight", &[8, 10]), ("blk.0.ffn_up.weight", &[8, 4]), ("blk.1.ffn_up.weight", &[8, 4]), ("blk.2.ffn_up.weight", &[8, 4]), ("blk.2.nextn.eh_proj.weight", &[16, 8])],
            ),
        )
        .unwrap();
        std::fs::write(&two, file(&[], &[("per_layer_token_embd.weight", &[128, 1000])])).unwrap();
        assert_eq!(named_params(&one), Some(80 + 32 + 32), "the embedding and blocks 0 and 1");
        // No MTP layers, no per-layer table: every tensor.
        let plain = dir.join("plain.gguf");
        std::fs::write(&plain, file(&[("llama.block_count", 2)], &[("blk.0.w", &[3, 3]), ("blk.1.w", &[3, 3]), ("output.weight", &[2])])).unwrap();
        assert_eq!(named_params(&plain), Some(20));
        std::fs::write(&plain, b"GGUX").unwrap();
        assert_eq!(named_params(&plain), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A split model is all of its shards, named by any of them; its
    /// per-layer table — wherever it is, whatever its type — is measured from
    /// the tensor table and left out of what goes on the GPU.
    #[test]
    fn a_split_model_counts_every_shard_and_its_per_layer_table_apart() {
        let dir = std::env::temp_dir().join(format!("chaty-gguf-split-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let one = dir.join("m-Q4_K_M-00001-of-00002.gguf");
        let two = dir.join("m-Q4_K_M-00002-of-00002.gguf");
        std::fs::write(&one, gguf_with_data(&[("output.weight", 64), ("blk.0.attn_q.weight", 0)], 96)).unwrap();
        std::fs::write(&two, gguf_with_data(&[("per_layer_token_embd.weight", 0), ("per_layer_token_embd.scale", 128)], 132)).unwrap();
        let total = std::fs::metadata(&one).unwrap().len() + std::fs::metadata(&two).unwrap().len();

        assert_eq!(model_files(&two), vec![one.clone(), two.clone()]);
        assert_eq!(per_layer_table_bytes(&one), 132, "128 to the next tensor, 4 to the end");
        assert_eq!(layer_weight_bytes(&one), total - 132);

        // One file, no table: the file. A shard missing on disk is left out.
        let single = dir.join("solo.gguf");
        std::fs::write(&single, gguf_with_data(&[("blk.0.attn_q.weight", 0)], 40)).unwrap();
        assert_eq!(model_files(&single), vec![single.clone()]);
        assert_eq!(per_layer_table_bytes(&single), 0);
        assert_eq!(layer_weight_bytes(&single), std::fs::metadata(&single).unwrap().len());
        std::fs::remove_file(&two).unwrap();
        assert_eq!(model_files(&one), vec![one.clone()]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_file_that_is_not_gguf_says_so() {
        assert_eq!(read_header(Cursor::new(b"NOPE....".to_vec()), true, false).unwrap_err(), HeaderError::NotGguf);
        assert_eq!(read_header(Cursor::new(b"GGUF".to_vec()), true, false).unwrap_err(), HeaderError::Malformed);
    }
}
