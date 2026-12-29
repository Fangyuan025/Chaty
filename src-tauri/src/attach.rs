//! Read a user-attached file into plain text so it can be injected as context
//! ("长文档秒问"). Text files auto-decode UTF-8 / GB18030; PDFs are extracted.

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::Manager;

/// What a document is read up to. How much of it a model is given depends on
/// its window, which the frontend knows (`attachedDoc.ts`): here it was cut at
/// 16,000 characters, and there again at 9,000, whatever the model could take.
const MAX_CHARS: usize = 400_000;
/// Pages of a scan handed on as pictures. Fewer go to a model of a small window.
const MAX_PAGES: usize = 24;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    pub name: String,
    pub kind: String,
    pub text: String,
    pub chars: usize,
    pub truncated: bool,
    /// Embedded raster images extracted from the document (cached copies) —
    /// vision models see these alongside the text; empty for plain text files.
    pub images: Vec<String>,
    /// For a scan: how many pages it has. `images` are its pages then, from the
    /// first, and `text` is empty.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pages: Option<usize>,
}

#[tauri::command]
pub async fn read_attachment(app: tauri::AppHandle, path: String) -> Result<Attachment, String> {
    read(path, app.path().app_data_dir().map_err(|e| e.to_string())?.join("ocr-models")).await
}

/// `read_attachment` for a caller that has no window (toolserver).
/// `ocr_models` is where the text recognizer's models are kept.
pub(crate) async fn read(path: String, ocr_models: PathBuf) -> Result<Attachment, String> {
    let p = Path::new(&path);
    let name = p
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("file")
        .to_string();
    let ext = p
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();

    let (kind, mut text) = match ext.as_str() {
        "pdf" => {
            let path = path.clone();
            let extracted =
                tokio::task::spawn_blocking(move || crate::rag::extract_pdf(&path))
                    .await
                    .map_err(|e| e.to_string())?;
            match extracted {
                Err(e) if crate::rag::is_scan(&e) => return scan(name, p.to_path_buf(), e).await,
                other => ("pdf".to_string(), other?),
            }
        }
        "docx" => ("docx".to_string(), crate::rag::extract_docx(&path)?),
        "xlsx" => ("xlsx".to_string(), crate::rag::extract_xlsx(&path)?),
        "pptx" => ("pptx".to_string(), crate::rag::extract_pptx(&path)?),
        "png" | "jpg" | "jpeg" | "webp" | "bmp" | "gif" => {
            let text = crate::ocr::ocr_image(ocr_models, path.clone())
                .await
                .map_err(|e| trf!("OCR 失败：{e:#}", "OCR failed: {e:#}"))?;
            ("image".to_string(), text)
        }
        _ => ("text".to_string(), read_text_file(&path, &name, &ext)?),
    };

    // Embedded images (docx/xlsx/pptx/pdf) ride along so vision models can SEE
    // charts, photos and screenshots inside the document — not just the text.
    let images = if matches!(ext.as_str(), "pdf" | "docx" | "xlsx" | "pptx") {
        let p2 = path.clone();
        tokio::task::spawn_blocking(move || crate::docimg::extract_embedded_images(&p2, 6, &crate::pictures::dir()))
            .await
            .unwrap_or_default()
    } else {
        Vec::new()
    };

    let total = text.chars().count();
    let truncated = total > MAX_CHARS;
    if truncated {
        text = text.chars().take(MAX_CHARS).collect();
    }
    let text = text.trim().to_string();
    if text.is_empty() && images.is_empty() {
        return Err(trf!("没有从文件中解析到文本内容", "no text could be read from the file"));
    }

    Ok(Attachment {
        name,
        kind,
        chars: total,
        truncated,
        text,
        images,
        pages: None,
    })
}

/// A PDF whose pages are pictures: the pages themselves, for a model that
/// sees. It was refused, though a photo of the same page could be attached.
/// `why` is what is said where the pages cannot be taken out either.
async fn scan(name: String, path: PathBuf, why: String) -> Result<Attachment, String> {
    let (images, pages) = tokio::task::spawn_blocking(move || {
        let path = path.to_string_lossy();
        (
            crate::docimg::pdf_page_images(&path, MAX_PAGES, &crate::pictures::dir()),
            crate::docimg::pdf_page_count(&path),
        )
    })
    .await
    .map_err(|e| e.to_string())?;
    if images.is_empty() {
        return Err(why);
    }
    Ok(Attachment {
        name,
        kind: "scan".into(),
        text: String::new(),
        chars: 0,
        truncated: pages > images.len(),
        images,
        pages: Some(pages),
    })
}

/// Read a text file in the encoding it is in (see `textenc`): UTF-16 from
/// Notepad, Big5 and Shift_JIS were read as GB18030 before.
/// A file read as text. A binary one — an old .doc, a zip, a recording —
/// came through as a page of mojibake, which the model was handed as the
/// document; it is turned away, saying what can be attached.
fn read_text_file(path: &str, name: &str, ext: &str) -> Result<String, String> {
    let bytes = std::fs::read(path).map_err(crate::agent::io_said)?;
    if crate::textenc::looks_binary(&bytes) {
        return Err(not_text(name, ext));
    }
    Ok(crate::textenc::decode_unlabeled(&bytes))
}

/// Why a binary file can't be attached, and what to do instead.
fn not_text(name: &str, ext: &str) -> String {
    match ext {
        "doc" | "xls" | "ppt" => trf!(
            "{name} 是旧版 Office 格式，读不了：另存为 .docx、.xlsx、.pptx 或 PDF 后再附加",
            "{name} is in the old Office format, which can't be read: save it as .docx, .xlsx or .pptx, or as a PDF, and attach that"
        ),
        "pages" | "numbers" | "key" => trf!(
            "{name} 是 Pages、Numbers 或 Keynote 文件，读不了：导出为 PDF、Word、Excel 或 PowerPoint 后再附加",
            "{name} is a Pages, Numbers or Keynote file, which can't be read: export it as a PDF, or to Word, Excel or PowerPoint, and attach that"
        ),
        _ => trf!(
            "{name} 不是文本文件，读不了。能附加的有文本和代码、PDF、Word(.docx)、Excel(.xlsx)、PowerPoint(.pptx)和图片",
            "{name} is not a text file, so it can't be read. You can attach text and code, a PDF, Word (.docx), Excel (.xlsx), PowerPoint (.pptx) or an image"
        ),
    }
}
