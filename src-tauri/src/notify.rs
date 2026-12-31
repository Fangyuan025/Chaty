//! A system notification when something Chaty was doing finishes while it is
//! not in front — a reply, a Code turn, a picture, a piece, a download.
//!
//! Local models are slow to answer and Code turns run for minutes: the user
//! goes to another app and comes back to look. Now the system says when it is
//! done, and a click on it brings Chaty forward at what finished (the page is
//! told what by `notify-open`).
//!
//! The page asks (`notify_done`); the backend posts only when the main window
//! is not the one in front — hidden, minimised, or another app's active.
//! macOS: UserNotifications, the system asking once whether Chaty may.
//! Windows: a toast, under an AppUserModelID registered for the current user
//! (not set on the process: that would part the running window from a
//! taskbar pin). Linux: the desktop's notification service over D-Bus.

use serde::{Deserialize, Serialize};
use std::sync::OnceLock;
use tauri::{AppHandle, Emitter, Manager};

static APP: OnceLock<AppHandle> = OnceLock::new();

/// What a notification opens: `kind` is "chat", "code", "research", "image",
/// "music" or "store", `id` which one of them ("" for the store).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Target {
    pub kind: String,
    pub id: String,
}

/// One notification per thing: a newer one for it takes the older's place.
fn ident(t: &Target) -> String {
    let id: String = t.id.chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')).take(48).collect();
    format!("chaty.{}.{}", t.kind, id)
}

/// At most `max` characters, cut at a character with "…".
fn clip(s: &str, max: usize) -> String {
    let s = s.trim();
    if s.chars().count() <= max {
        return s.to_string();
    }
    let cut: String = s.chars().take(max.saturating_sub(1)).collect();
    format!("{}…", cut.trim_end())
}

/// Whether the main window is the one in front.
fn in_front(app: &AppHandle) -> bool {
    app.get_webview_window("main")
        .map(|w| {
            w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false) && w.is_focused().unwrap_or(false)
        })
        .unwrap_or(false)
}

/// Called once at startup, on the main thread.
pub fn init(app: &AppHandle) {
    let _ = APP.set(app.clone());
    platform::init(app);
}

/// Say that something finished, when Chaty is not in front. True when a
/// notification was sent on its way (the system may still keep it back:
/// not allowed, Focus on).
#[tauri::command]
pub fn notify_done(app: AppHandle, title: String, body: String, target: Target) -> bool {
    if in_front(&app) {
        return false;
    }
    platform::post(&app, &clip(&title, 80), &clip(&body, 180), &target)
}

/// A notification was clicked: Chaty comes forward, and the page opens what
/// it was about.
fn clicked(target_json: &str) {
    let Some(app) = APP.get() else { return };
    crate::show_main_window(app);
    if let Ok(t) = serde_json::from_str::<Target>(target_json) {
        let _ = app.emit("notify-open", t);
    }
}

/// The app's icon as a file, for the systems that take a notification's icon
/// by path. Written once into the app's data folder.
#[cfg(any(windows, target_os = "linux"))]
fn icon_file(app: &AppHandle) -> Option<std::path::PathBuf> {
    const ICON: &[u8] = include_bytes!("../icons/128x128@2x.png");
    let path = app.path().app_data_dir().ok()?.join("notify-icon.png");
    let same = std::fs::metadata(&path).map(|m| m.len() == ICON.len() as u64).unwrap_or(false);
    if !same {
        std::fs::create_dir_all(path.parent()?).ok()?;
        std::fs::write(&path, ICON).ok()?;
    }
    Some(path)
}

#[cfg(target_os = "macos")]
mod platform {
    use super::Target;
    use block2::{Block, RcBlock};
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, Bool};
    use objc2::{class, define_class, msg_send, ClassType};
    use objc2_foundation::{NSObject, NSString};
    use std::sync::atomic::{AtomicBool, Ordering};
    use tauri::AppHandle;

    #[link(name = "UserNotifications", kind = "framework")]
    extern "C" {}

    /// Set when the app runs from its bundle: UserNotifications aborts the
    /// process when asked from a bare binary (`tauri dev`).
    static READY: AtomicBool = AtomicBool::new(false);

    // UNAuthorizationOptions and UNNotificationPresentationOptions.
    const AUTH_SOUND: usize = 1 << 1;
    const AUTH_ALERT: usize = 1 << 2;
    const SHOW_SOUND: usize = 1 << 1;
    const SHOW_LIST: usize = 1 << 3;
    const SHOW_BANNER: usize = 1 << 4;

    define_class!(
        // SAFETY: NSObject has no subclassing requirements; no Drop.
        #[unsafe(super(NSObject))]
        #[name = "ChatyNotifyDelegate"]
        struct Delegate;

        impl Delegate {
            /// Clicked (or opened from Notification Center).
            #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
            fn did_receive(&self, _center: *mut AnyObject, response: *mut AnyObject, done: &Block<dyn Fn()>) {
                // SAFETY: a live UNNotificationResponse; each step is a
                // property of the object before it, userInfo an NSDictionary.
                let target = unsafe {
                    let n: *mut AnyObject = msg_send![response, notification];
                    let req: *mut AnyObject = msg_send![n, request];
                    let content: *mut AnyObject = msg_send![req, content];
                    let info: *mut AnyObject = msg_send![content, userInfo];
                    let key = NSString::from_str("target");
                    let v: *mut AnyObject = if info.is_null() { std::ptr::null_mut() } else { msg_send![info, objectForKey: &*key] };
                    (!v.is_null()).then(|| (*(v as *const NSString)).to_string())
                };
                if let Some(t) = target {
                    super::clicked(&t);
                }
                done.call(());
            }

            /// One arriving while Chaty is the active app (its window not in
            /// front: another of its windows is): shown all the same.
            #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
            fn will_present(&self, _center: *mut AnyObject, _n: *mut AnyObject, done: &Block<dyn Fn(usize)>) {
                done.call((SHOW_BANNER | SHOW_LIST | SHOW_SOUND,));
            }
        }
    );

    fn center() -> *mut AnyObject {
        // SAFETY: a class method; only reached once READY says the bundle is there.
        unsafe { msg_send![class!(UNUserNotificationCenter), currentNotificationCenter] }
    }

    pub fn init(_app: &AppHandle) {
        // SAFETY: NSBundle class methods and properties; main thread.
        unsafe {
            let bundle: *mut AnyObject = msg_send![class!(NSBundle), mainBundle];
            if bundle.is_null() {
                return;
            }
            let id: *mut AnyObject = msg_send![bundle, bundleIdentifier];
            let path: *mut NSString = msg_send![bundle, bundlePath];
            if id.is_null() || path.is_null() || !(*path).to_string().ends_with(".app") {
                return;
            }
            let delegate: Retained<Delegate> = msg_send![Delegate::class(), new];
            let _: () = msg_send![center(), setDelegate: &*delegate];
            // The center holds its delegate weakly: it lives as long as the app.
            std::mem::forget(delegate);
        }
        READY.store(true, Ordering::SeqCst);
    }

    pub fn post(_app: &AppHandle, title: &str, body: &str, target: &Target) -> bool {
        if !READY.load(Ordering::SeqCst) {
            return false;
        }
        let (title, body) = (title.to_string(), body.to_string());
        let ident = super::ident(target);
        let json = serde_json::to_string(target).unwrap_or_default();
        // Asked every time, answered from what the user chose after the first:
        // the system's question comes once, when there is first something to say.
        let asked = RcBlock::new(move |granted: Bool, _err: *mut AnyObject| {
            if granted.as_bool() {
                // SAFETY: plain object creation and properties, on the
                // center's queue, which these allow.
                unsafe { add(&title, &body, &ident, &json) };
            }
        });
        // SAFETY: the block is copied by the center; options are its flags.
        unsafe {
            let _: () = msg_send![center(), requestAuthorizationWithOptions: AUTH_ALERT | AUTH_SOUND, completionHandler: &*asked];
        }
        true
    }

    unsafe fn add(title: &str, body: &str, ident: &str, json: &str) {
        let Some(content): Option<Retained<AnyObject>> = msg_send![class!(UNMutableNotificationContent), new] else {
            return;
        };
        let _: () = msg_send![&*content, setTitle: &*NSString::from_str(title)];
        let _: () = msg_send![&*content, setBody: &*NSString::from_str(body)];
        let sound: *mut AnyObject = msg_send![class!(UNNotificationSound), defaultSound];
        let _: () = msg_send![&*content, setSound: sound];
        let key = NSString::from_str("target");
        let val = NSString::from_str(json);
        let info: *mut AnyObject = msg_send![class!(NSDictionary), dictionaryWithObject: &*val, forKey: &*key];
        let _: () = msg_send![&*content, setUserInfo: info];
        let id = NSString::from_str(ident);
        let req: *mut AnyObject = msg_send![
            class!(UNNotificationRequest),
            requestWithIdentifier: &*id,
            content: &*content,
            trigger: std::ptr::null_mut::<AnyObject>()
        ];
        if req.is_null() {
            return;
        }
        let none: Option<&Block<dyn Fn(*mut AnyObject)>> = None;
        let _: () = msg_send![center(), addNotificationRequest: req, withCompletionHandler: none];
    }
}

#[cfg(windows)]
mod platform {
    use super::Target;
    use std::sync::{Mutex, OnceLock};
    use tauri::AppHandle;
    use windows::core::{IInspectable, HSTRING};
    use windows::Data::Xml::Dom::XmlDocument;
    use windows::Foundation::TypedEventHandler;
    use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};

    /// The same as the bundle identifier.
    const AUMID: &str = "com.chaty.desktop";
    static READY: OnceLock<bool> = OnceLock::new();
    /// Toasts shown, kept so a click on one still reaches its handler.
    static KEPT: Mutex<Vec<ToastNotification>> = Mutex::new(Vec::new());

    pub fn init(app: &AppHandle) {
        let icon = super::icon_file(app);
        let _ = READY.set(register(icon.as_deref()).is_ok());
    }

    /// Name the app's toasts for the current user: the toast says "Chaty"
    /// with its icon, without a Start menu shortcut carrying the id.
    fn register(icon: Option<&std::path::Path>) -> windows::core::Result<()> {
        use windows::Win32::System::Registry::{
            RegCloseKey, RegCreateKeyExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_SET_VALUE, REG_OPTION_NON_VOLATILE, REG_SZ,
        };
        let path = HSTRING::from(format!("Software\\Classes\\AppUserModelId\\{AUMID}"));
        let mut key = HKEY::default();
        // SAFETY: a key of the current user's, opened to set two values and closed.
        unsafe {
            RegCreateKeyExW(HKEY_CURRENT_USER, &path, None, None, REG_OPTION_NON_VOLATILE, KEY_SET_VALUE, None, &mut key, None).ok()?;
            let put = |name: &str, value: &str| {
                let wide: Vec<u16> = value.encode_utf16().chain(std::iter::once(0)).collect();
                let bytes = std::slice::from_raw_parts(wide.as_ptr() as *const u8, wide.len() * 2);
                RegSetValueExW(key, &HSTRING::from(name), None, REG_SZ, Some(bytes))
            };
            let mut r = put("DisplayName", "Chaty").ok();
            if let Some(icon) = icon {
                r = r.and(put("IconUri", &icon.to_string_lossy()).ok());
            }
            let _ = RegCloseKey(key);
            r
        }
    }

    fn esc(s: &str) -> String {
        s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
    }

    pub fn post(_app: &AppHandle, title: &str, body: &str, target: &Target) -> bool {
        if READY.get() != Some(&true) {
            return false;
        }
        show(title, body, target).is_ok()
    }

    fn show(title: &str, body: &str, target: &Target) -> windows::core::Result<()> {
        let json = serde_json::to_string(target).unwrap_or_default();
        let xml = format!(
            "<toast launch=\"{}\"><visual><binding template=\"ToastGeneric\"><text>{}</text><text>{}</text></binding></visual></toast>",
            esc(&json),
            esc(title),
            esc(body)
        );
        let doc = XmlDocument::new()?;
        doc.LoadXml(&HSTRING::from(xml))?;
        let toast = ToastNotification::CreateToastNotification(&doc)?;
        let tag: String = super::ident(target).chars().rev().take(64).collect::<Vec<_>>().into_iter().rev().collect();
        toast.SetTag(&HSTRING::from(tag))?;
        toast.SetGroup(&HSTRING::from("chaty"))?;
        toast.Activated(&TypedEventHandler::<ToastNotification, IInspectable>::new(move |_, _| {
            super::clicked(&json);
            Ok(())
        }))?;
        ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(AUMID))?.Show(&toast)?;
        let mut kept = KEPT.lock().unwrap_or_else(|e| e.into_inner());
        kept.push(toast);
        let extra = kept.len().saturating_sub(16);
        kept.drain(..extra);
        Ok(())
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use super::Target;
    use futures_util::StreamExt;
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};
    use tauri::AppHandle;
    use zbus::zvariant::Value;

    static ICON: OnceLock<String> = OnceLock::new();
    /// Notification ids the service gave, with what each opens; and the id
    /// each thing last had, for the next one about it to take its place.
    static SENT: Mutex<Option<(HashMap<u32, String>, HashMap<String, u32>)>> = Mutex::new(None);
    static CONN: tokio::sync::OnceCell<Option<zbus::Connection>> = tokio::sync::OnceCell::const_new();

    pub fn init(app: &AppHandle) {
        let icon = super::icon_file(app).map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
        let _ = ICON.set(icon);
    }

    async fn proxy() -> Option<zbus::Proxy<'static>> {
        let conn = CONN
            .get_or_init(|| async {
                let conn = zbus::Connection::session().await.ok()?;
                // Clicks come back as a signal: listened to from the first one on.
                let listen = conn.clone();
                tauri::async_runtime::spawn(async move {
                    let Ok(p) = service(&listen).await else { return };
                    let Ok(mut clicks) = p.receive_signal("ActionInvoked").await else { return };
                    while let Some(msg) = clicks.next().await {
                        let Ok((id, action)) = msg.body().deserialize::<(u32, String)>() else { continue };
                        if action != "default" {
                            continue;
                        }
                        let json = SENT.lock().ok().and_then(|s| s.as_ref().and_then(|(by_id, _)| by_id.get(&id).cloned()));
                        if let Some(json) = json {
                            super::clicked(&json);
                        }
                    }
                });
                Some(conn)
            })
            .await
            .clone()?;
        service(&conn).await.ok()
    }

    async fn service(conn: &zbus::Connection) -> zbus::Result<zbus::Proxy<'static>> {
        zbus::Proxy::new(conn, "org.freedesktop.Notifications", "/org/freedesktop/Notifications", "org.freedesktop.Notifications").await
    }

    pub fn post(_app: &AppHandle, title: &str, body: &str, target: &Target) -> bool {
        let (title, body) = (title.to_string(), body.to_string());
        let ident = super::ident(target);
        let json = serde_json::to_string(target).unwrap_or_default();
        tauri::async_runtime::spawn(async move {
            let Some(p) = proxy().await else { return };
            let replaces = SENT.lock().ok().and_then(|s| s.as_ref().and_then(|(_, by_ident)| by_ident.get(&ident).copied())).unwrap_or(0);
            let icon = ICON.get().cloned().unwrap_or_default();
            let mut hints: HashMap<&str, Value> = HashMap::new();
            hints.insert("desktop-entry", Value::from("Chaty"));
            // Clicking the notification itself is its "default" action.
            let actions = vec!["default", "Chaty"];
            let sent: zbus::Result<u32> = p
                .call("Notify", &("Chaty", replaces, icon.as_str(), title.as_str(), body.as_str(), actions, hints, -1i32))
                .await;
            if let Ok(id) = sent {
                if let Ok(mut s) = SENT.lock() {
                    let (by_id, by_ident) = s.get_or_insert_with(Default::default);
                    // Old ones are gone from the screen long since.
                    if by_id.len() >= 64 {
                        by_id.clear();
                        by_ident.clear();
                    }
                    by_id.insert(id, json);
                    by_ident.insert(ident, id);
                }
            }
        });
        true
    }
}

#[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
mod platform {
    use super::Target;
    use tauri::AppHandle;
    pub fn init(_app: &AppHandle) {}
    pub fn post(_app: &AppHandle, _title: &str, _body: &str, _target: &Target) -> bool {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::{clip, ident, Target};

    #[test]
    fn one_per_thing_and_short() {
        let t = Target { kind: "chat".into(), id: "ab12-cd34".into() };
        assert_eq!(ident(&t), "chaty.chat.ab12-cd34");
        let odd = Target { kind: "code".into(), id: "a/b c\"d".into() };
        assert_eq!(ident(&odd), "chaty.code.abcd");
        assert_eq!(clip("  short  ", 10), "short");
        assert_eq!(clip("一二三四五六", 4), "一二三…");
        assert_eq!(clip("abc def ghi", 6), "abc d…");
    }
}
