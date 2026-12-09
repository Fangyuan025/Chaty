/**
 * The files Chaty reads as documents: what the file pickers of the chat, Code
 * and the knowledge base offer, and what a folder brings into the knowledge
 * base (`SUPPORTED_EXTS` in rag.rs, which a test keeps the same as this).
 */
export const DOC_EXTS = [
  "pdf", "docx", "xlsx", "pptx", "png", "jpg", "jpeg", "webp", "bmp", "gif",
  "txt", "md", "markdown", "mdx", "rst", "org", "tex", "log", "csv", "tsv", "json", "jsonl",
  "ndjson", "yaml", "yml", "toml", "ini", "cfg", "conf", "properties", "env",
  "html", "htm", "xml", "css", "scss", "sass", "less", "vue", "svelte", "astro",
  "js", "mjs", "cjs", "jsx", "ts", "tsx", "py", "pyi", "rs", "go", "java", "kt", "kts", "c", "h",
  "cpp", "cc", "cxx", "hpp", "hh", "cs", "rb", "php", "swift", "scala", "sh", "bash", "zsh",
  "fish", "ps1", "bat", "sql", "lua", "r", "jl", "pl", "pm", "dart", "ex", "exs", "erl", "hs",
  "clj", "cljs", "elm", "ml", "fs", "vb", "gradle", "groovy", "m", "mm",
];
