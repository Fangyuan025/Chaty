//! The Code agent's tools by name, as the frontend's `invoke` names them, for
//! whatever runs the agent loop outside the app's window: the bench
//! (`chaty-headless` on its own) and an editor's session (`acp`).
//!
//! Arg keys are read in snake_case and in camelCase — what ipc.ts sends.
//! An error is the same string a Tauri command rejection would carry, so
//! markers like NEED_DIR_GRANT survive verbatim.

use serde_json::Value;

use crate::agent as ag;
use crate::search;

/// Fetch an arg accepting both snake_case and camelCase keys.
pub fn arg<'a>(args: &'a Value, snake: &str) -> Option<&'a Value> {
    if let Some(v) = args.get(snake) {
        if !v.is_null() {
            return Some(v);
        }
    }
    let mut camel = String::new();
    for (i, part) in snake.split('_').enumerate() {
        if i == 0 {
            camel.push_str(part);
        } else if let Some(c) = part.chars().next() {
            camel.push(c.to_ascii_uppercase());
            camel.push_str(&part[c.len_utf8()..]);
        }
    }
    args.get(&camel).filter(|v| !v.is_null())
}

pub fn s_arg(args: &Value, k: &str) -> Option<String> {
    arg(args, k).and_then(|v| v.as_str()).map(String::from)
}
pub fn req_s(args: &Value, k: &str) -> Result<String, String> {
    s_arg(args, k).ok_or_else(|| format!("missing arg: {k}"))
}
pub fn u_arg(args: &Value, k: &str) -> Option<u64> {
    arg(args, k).and_then(|v| v.as_u64())
}
pub fn b_arg(args: &Value, k: &str) -> Option<bool> {
    arg(args, k).and_then(|v| v.as_bool())
}

pub fn ok<T: serde::Serialize>(v: T) -> Result<Value, String> {
    serde_json::to_value(v).map_err(|e| e.to_string())
}
pub fn res<T: serde::Serialize>(r: Result<T, String>) -> Result<Value, String> {
    r.and_then(ok)
}

/// Where the text recognizer's models are kept, as the app keeps them.
fn ocr_models() -> std::path::PathBuf {
    crate::errlog::chaty_data_dir().join("ocr-models")
}

/// Run one tool command.
pub async fn call(cmd: &str, args: &Value) -> Result<Value, String> {
    match cmd {
        // ---- workspace & grants ----
        "agent_set_workspace" => req_s(args, "path").and_then(|p| res(ag::agent_set_workspace(p))),
        "agent_set_lang" => req_s(args, "lang").map(|l| {
            ag::set_lang(&l);
            Value::Null
        }),
        "agent_set_edit_anchors" => {
            ag::agent_set_edit_anchors(b_arg(args, "on").unwrap_or(false));
            Ok(Value::Null)
        }
        "agent_set_shell" => ok(ag::agent_set_shell(s_arg(args, "id"))),
        "browser_set_headless" => {
            crate::browser::set_headless(b_arg(args, "on").unwrap_or(false));
            Ok(Value::Null)
        }
        "agent_get_workspace" => ok(ag::agent_get_workspace()),
        "skill_live_support" => match req_s(args, "name") {
            Ok(n) => ok(crate::skillsync::live_support(&n)),
            Err(e) => Err(e),
        },
        "agent_grant_dir" => req_s(args, "path").and_then(|p| res(ag::agent_grant_dir(p))),
        "agent_revoke_dir" => req_s(args, "path").map(|p| {
            ag::agent_revoke_dir(p);
            Value::Null
        }),
        "agent_list_grants" => ok(ag::agent_list_grants()),
        "agent_clear_grants" => {
            ag::agent_clear_grants();
            Ok(Value::Null)
        }

        // ---- files & search ----
        "agent_read_file" => req_s(args, "path").and_then(|p| {
            res(ag::agent_read_file(
                p,
                u_arg(args, "offset").map(|v| v as usize),
                u_arg(args, "limit").map(|v| v as usize),
                u_arg(args, "max_chars").map(|v| v as usize),
                s_arg(args, "symbol"),
            ))
        }),
        "agent_read_file_raw" => req_s(args, "path").and_then(|p| res(ag::agent_read_file_raw(p))),
        "agent_write_file" => match (req_s(args, "path"), req_s(args, "content")) {
            (Ok(p), Ok(c)) => res(ag::agent_write_file(p, c)),
            (Err(e), _) | (_, Err(e)) => Err(e),
        },
        "agent_edit_file" => match (
            req_s(args, "path"),
            req_s(args, "old_string"),
            req_s(args, "new_string"),
        ) {
            (Ok(p), Ok(o), Ok(n)) => res(ag::agent_edit_file(p, o, n, b_arg(args, "replace_all"))),
            (Err(e), _, _) | (_, Err(e), _) | (_, _, Err(e)) => Err(e),
        },
        "agent_edit_lines" => req_s(args, "path").and_then(|p| {
            let edits = arg(args, "edits").cloned().unwrap_or(Value::Null);
            res(ag::agent_edit_lines(p, edits))
        }),
        "agent_multi_edit" => {
            let edits = arg(args, "edits")
                .cloned()
                .ok_or_else(|| "missing arg: edits".to_string())
                .and_then(|v| serde_json::from_value(v).map_err(|e| e.to_string()));
            match (req_s(args, "path"), edits) {
                (Ok(p), Ok(e)) => res(ag::agent_multi_edit(p, e)),
                (Err(e), _) | (_, Err(e)) => Err(e),
            }
        }
        "agent_edit_check" => {
            let prior: Vec<ag::EditOp> = arg(args, "prior")
                .cloned()
                .and_then(|v| serde_json::from_value(v).ok())
                .unwrap_or_default();
            match (req_s(args, "path"), req_s(args, "old_string")) {
                (Ok(p), Ok(o)) => res(ag::agent_edit_check(p, prior, o, b_arg(args, "done").unwrap_or(false))),
                (Err(e), _) | (_, Err(e)) => Err(e),
            }
        }
        "agent_read_doc" => match req_s(args, "path") {
            Ok(p) => res(ag::read_doc(&p, Some(ocr_models()), args.get("offset").and_then(|v| v.as_u64()).map(|n| n as usize)).await),
            Err(e) => Err(e),
        },
        "read_attachment" => match req_s(args, "path") {
            Ok(p) => res(crate::attach::read(p, ocr_models()).await),
            Err(e) => Err(e),
        },
        "agent_outline" => req_s(args, "path").and_then(|p| res(ag::agent_outline(p))),
        "agent_list_dir" => res(ag::agent_list_dir(s_arg(args, "path"))),
        "agent_glob" => req_s(args, "pattern").and_then(|p| res(ag::agent_glob(p))),
        "agent_list_files" => res(ag::agent_list_files(
            s_arg(args, "query"),
            u_arg(args, "limit").map(|v| v as usize),
        )),
        "agent_gone_files" => res(ag::agent_gone_files(
            args.get("paths").and_then(|v| serde_json::from_value(v.clone()).ok()).unwrap_or_default(),
        )),
        "agent_search_code" => req_s(args, "query").and_then(|q| {
            res(ag::agent_search_code(q, u_arg(args, "k").map(|v| v as usize)))
        }),
        "agent_grep" => req_s(args, "pattern").and_then(|p| {
            res(ag::agent_grep(p, s_arg(args, "path"), s_arg(args, "glob")))
        }),
        "agent_search_files" => req_s(args, "query").and_then(|q| {
            res(ag::agent_search_files(
                q,
                s_arg(args, "path"),
                b_arg(args, "names_only"),
            ))
        }),
        "agent_understand_repo" => res(ag::agent_understand_repo()),
        "agent_validate_change" => {
            let files = arg(args, "files")
                .cloned()
                .map(|v| serde_json::from_value::<Vec<String>>(v).map_err(|e| e.to_string()))
                .transpose();
            match files {
                Ok(f) => res(ag::agent_validate_change(f).await),
                Err(e) => Err(e),
            }
        }

        // ---- checkpoints ----
        "agent_checkpoint_begin" => ok(ag::agent_checkpoint_begin()),
        "agent_checkpoint_changes" => u_arg(args, "id")
            .ok_or_else(|| "missing arg: id".to_string())
            .and_then(|i| ok(ag::agent_checkpoint_changes(i))),
        "agent_checkpoint_revert_to" => u_arg(args, "id")
            .ok_or_else(|| "missing arg: id".to_string())
            .and_then(|i| res(ag::agent_checkpoint_revert_to(i))),

        // ---- bash & background jobs ----
        "agent_bash" => match req_s(args, "command") {
            Ok(c) => res(
                ag::agent_bash(c, u_arg(args, "timeout_secs"), s_arg(args, "sudo_password"))
                    .await,
            ),
            Err(e) => Err(e),
        },
        "agent_bash_bg" => req_s(args, "command").and_then(|c| res(ag::agent_bash_bg(c, b_arg(args, "interactive")))),
        "agent_bg_input" => u_arg(args, "id").ok_or_else(|| "missing arg: id".to_string()).and_then(|i| {
            let keys = arg(args, "keys")
                .and_then(|v| v.as_array())
                .map(|a| a.iter().filter_map(|k| k.as_str().map(str::to_string)).collect());
            res(ag::agent_bg_input(i, s_arg(args, "text"), keys, b_arg(args, "enter")))
        }),
        "agent_bg_output" => u_arg(args, "id")
            .ok_or_else(|| "missing arg: id".to_string())
            .and_then(|i| res(ag::agent_bg_output(i))),
        "agent_bg_kill" => u_arg(args, "id")
            .ok_or_else(|| "missing arg: id".to_string())
            .and_then(|i| res(ag::agent_bg_kill(i))),
        "agent_set_session" => req_s(args, "id").map(|id| {
            ag::agent_set_session(id);
            Value::Null
        }),
        "agent_bg_all" => ok(ag::agent_bg_all()),
        "agent_bg_list" => ok(ag::agent_bg_list()),
        "agent_bg_reap" => ok(ag::agent_bg_reap()),

        // ---- web tools ----
        "agent_web_download" => match (req_s(args, "url"), req_s(args, "path")) {
            (Ok(u), Ok(p)) => res(ag::agent_web_download(u, p).await),
            (Err(e), _) | (_, Err(e)) => Err(e),
        },
        "agent_dl_list" => ok(ag::agent_dl_list()),
        "agent_dl_reap" => ok(ag::agent_dl_reap()),
        "web_search" => match req_s(args, "query") {
            Ok(q) => res(search::web_search(q, b_arg(args, "patient")).await),
            Err(e) => Err(e),
        },
        // The agent's `web_fetch` goes through this. Without it every web task
        // in the bench failed on the tool rather than on the work, which is
        // indistinguishable from a page being down and made the whole web side
        // of code mode untestable.
        "fetch_page_ex" => match req_s(args, "url") {
            Ok(u) => res(crate::webx::fetch_page_ex(u, b_arg(args, "raw")).await),
            Err(e) => Err(e),
        },
        "site_search" => match (req_s(args, "site"), req_s(args, "query")) {
            (Ok(s), Ok(q)) => res(crate::webx::site_search(s, q).await),
            (Err(e), _) | (_, Err(e)) => Err(e),
        },
        "fetch_url" => match req_s(args, "url") {
            Ok(u) => res(search::fetch_url(u).await),
            Err(e) => Err(e),
        },

        // ---- browser tools (automation Chrome; set CHATY_BROWSER_HEADLESS=1
        // so bench sessions never open a visible window) ----
        "browser_refresh" => res(ag::browser_refresh().await),
        "browser_navigate" => match req_s(args, "url") {
            Ok(u) => res(ag::browser_navigate(u).await),
            Err(e) => Err(e),
        },
        "browser_read" => res(ag::browser_read(s_arg(args, "selector")).await),
        "browser_screenshot" => res(ag::browser_screenshot().await),
        "browser_snapshot" => res(ag::browser_snapshot().await),
        "browser_scroll" => res(
            ag::browser_scroll(s_arg(args, "to"), args.get("by").and_then(|v| v.as_f64())).await,
        ),
        "browser_tabs" => res(
            ag::browser_tabs(
                s_arg(args, "action"),
                args.get("index").and_then(|v| v.as_u64()).map(|n| n as usize),
                s_arg(args, "url"),
            )
            .await,
        ),
        "browser_eval" => match req_s(args, "expression") {
            Ok(x) => res(ag::browser_eval(x).await),
            Err(e) => Err(e),
        },
        "browser_click" => {
            let steps = args.get("steps").cloned().and_then(|v| serde_json::from_value(v).ok());
            res(ag::browser_click(s_arg(args, "selector"), s_arg(args, "text"), steps).await)
        }
        "browser_type" => {
            let steps = args.get("steps").cloned().and_then(|v| serde_json::from_value(v).ok());
            res(ag::browser_type(
                s_arg(args, "selector"),
                s_arg(args, "label"),
                s_arg(args, "text"),
                steps,
            )
            .await)
        }
        "browser_key" => {
            let keys = args.get("keys").cloned().and_then(|v| serde_json::from_value(v).ok());
            res(ag::browser_key(keys, s_arg(args, "key"), s_arg(args, "selector"), s_arg(args, "label")).await)
        }
        "browser_console" => res(ag::browser_console().await),
        "browser_close" => res(ag::browser_close().await),
        // MCP (2.0): the bench drives real servers through the real client.
        "mcp_connect" => {
            let name = match req_s(args, "name") { Ok(x) => x, Err(e) => return Err(e) };
            match serde_json::from_value(args.get("transport").cloned().unwrap_or_default()) {
                Ok(t) => res(crate::mcp::mcp_connect(name, t).await),
                Err(e) => Err(format!("bad transport: {e}")),
            }
        }
        "mcp_disconnect" => match req_s(args, "name") {
            Ok(name) => { crate::mcp::mcp_disconnect(name); Ok(Value::Null) }
            Err(e) => Err(e),
        },
        "mcp_call" => {
            let server = match req_s(args, "server") { Ok(x) => x, Err(e) => return Err(e) };
            let tool = match req_s(args, "tool") { Ok(x) => x, Err(e) => return Err(e) };
            res(crate::mcp::mcp_call(server, tool, args.get("args").cloned().unwrap_or_default()).await)
        }
        "portal_pick" => match serde_json::from_value(args.get("request").cloned().unwrap_or_default()) {
            Ok(request) => ok(crate::portal::pick_unparented(request).await),
            Err(e) => Err(format!("bad request: {e}")),
        },
        "agent_resolve_image" => match req_s(args, "path") {
            Ok(p) => res(ag::agent_resolve_image(p)),
            Err(e) => Err(e),
        },
        "missing_pictures" => match serde_json::from_value(args.get("paths").cloned().unwrap_or_default()) {
            Ok(paths) => ok(crate::pictures::missing(paths)),
            Err(e) => Err(format!("bad paths: {e}")),
        },
        _ => Err(format!("unsupported outside the app: {cmd}")),
    }
}
