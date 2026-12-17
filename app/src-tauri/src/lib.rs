pub mod keyring_bridge;
pub mod url_policy;

use keyring_bridge::{DeviceKekService, KeyringError, OsKeyringBackend};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::NewWindowResponse;
use tauri::{
    AppHandle, Manager, RunEvent, State, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_opener::OpenerExt;
#[cfg(all(target_os = "macos", not(debug_assertions)))]
use url_policy::LOCALHOST_MEDIA_PORT;
use url_policy::{is_allowed_webview_navigation, validate_external_url};

const MAIN_WINDOW_LABEL: &str = "main";
const TRAY_OPEN_ID: &str = "tray_open";
const TRAY_QUIT_ID: &str = "tray_quit";

struct QuittingState(AtomicBool);

impl QuittingState {
    fn new() -> Self {
        Self(AtomicBool::new(false))
    }

    fn is_quitting(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }

    fn mark_quitting(&self) {
        self.0.store(true, Ordering::SeqCst);
    }
}

fn focus_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn open_validated_external_url(app: &AppHandle, raw: &str) -> Result<(), String> {
    let parsed = validate_external_url(raw).map_err(|err| err.to_string())?;
    app.opener()
        .open_url(parsed.as_str(), None::<&str>)
        .map_err(|err| format!("Failed to open external URL: {err}"))
}

#[tauri::command]
fn open_external_url(app: AppHandle, url: String) -> Result<(), String> {
    open_validated_external_url(&app, &url)
}

#[tauri::command]
fn update_badge_count(window: WebviewWindow, count: u32) -> Result<(), String> {
    if window.label() != MAIN_WINDOW_LABEL {
        return Err("Badge updates are restricted to the main window".to_owned());
    }
    let badge_value = if count == 0 {
        None
    } else {
        Some(i64::from(count))
    };

    #[cfg(target_os = "macos")]
    {
        let label = if count == 0 {
            None
        } else {
            Some(count.to_string())
        };
        window
            .set_badge_label(label)
            .map_err(|err| format!("Failed to update macOS dock badge: {err}"))?;
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = window.set_badge_count(badge_value);
    }

    #[cfg(target_os = "macos")]
    let _ = badge_value;

    Ok(())
}

#[tauri::command]
fn keyring_is_available(service: State<'_, DeviceKekService>) -> bool {
    service.is_available()
}

#[tauri::command]
fn keyring_get_or_create_kek(
    service: State<'_, DeviceKekService>,
    slot_key: String,
) -> Result<String, KeyringError> {
    let kek = service.get_or_create_kek(&slot_key)?;
    let encoded = DeviceKekService::encode_kek_b64(&kek)?;
    Ok(encoded.to_string())
}

#[tauri::command]
fn keyring_get_kek(
    service: State<'_, DeviceKekService>,
    slot_key: String,
) -> Result<Option<String>, KeyringError> {
    match service.get_kek(&slot_key)? {
        Some(kek) => {
            let encoded = DeviceKekService::encode_kek_b64(&kek)?;
            Ok(Some(encoded.to_string()))
        }
        None => Ok(None),
    }
}

#[tauri::command]
fn keyring_delete_kek(
    service: State<'_, DeviceKekService>,
    slot_key: String,
) -> Result<(), KeyringError> {
    service.delete_kek(&slot_key)
}

fn setup_tray(app: &AppHandle, product_name: &str) -> tauri::Result<()> {
    let open_label = format!("Open {product_name}");
    let quit_label = format!("Quit {product_name}");

    let open_item = MenuItem::with_id(app, TRAY_OPEN_ID, open_label, true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, TRAY_QUIT_ID, quit_label, true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open_item, &quit_item])?;

    let mut tray_builder = TrayIconBuilder::with_id("main-tray")
        .menu(&menu)
        .tooltip(product_name)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            TRAY_OPEN_ID => focus_main_window(app),
            TRAY_QUIT_ID => {
                if let Some(quitting) = app.try_state::<QuittingState>() {
                    quitting.mark_quitting();
                }
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                focus_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        tray_builder = tray_builder.icon(icon.clone());
    }

    tray_builder.build(app)?;
    Ok(())
}

fn create_hardened_main_window(app: &AppHandle, product_name: &str) -> tauri::Result<()> {
    let dev_mode = cfg!(debug_assertions);
    let nav_handle = app.clone();
    let popup_handle = app.clone();

    let window_config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == MAIN_WINDOW_LABEL)
        .cloned();

    #[allow(unused_mut)]
    let mut builder = if let Some(mut cfg) = window_config {
        #[cfg(all(target_os = "macos", not(debug_assertions)))]
        {
            cfg.url = tauri::WebviewUrl::External(
                format!("http://localhost:{LOCALHOST_MEDIA_PORT}")
                    .parse()
                    .expect("valid localhost media URL"),
            );
        }
        WebviewWindowBuilder::from_config(app, &cfg)?
    } else {
        #[cfg(all(target_os = "macos", not(debug_assertions)))]
        let initial_url = tauri::WebviewUrl::External(
            format!("http://localhost:{LOCALHOST_MEDIA_PORT}")
                .parse()
                .expect("valid localhost media URL"),
        );
        #[cfg(not(all(target_os = "macos", not(debug_assertions))))]
        let initial_url = tauri::WebviewUrl::App("index.html".into());
        WebviewWindowBuilder::new(app, MAIN_WINDOW_LABEL, initial_url)
            .inner_size(1000.0, 600.0)
            .resizable(true)
    };

    builder = builder
        .title(product_name)
        .on_navigation(move |url| {
            if is_allowed_webview_navigation(url, dev_mode) {
                return true;
            }
            let _ = open_validated_external_url(&nav_handle, url.as_str());
            false
        })
        .on_new_window(move |url, _features| {
            let _ = open_validated_external_url(&popup_handle, url.as_str());
            NewWindowResponse::Deny
        });

    let window = builder.build()?;
    let close_handle = app.clone();
    let hide_window = window.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            let is_quitting = close_handle
                .try_state::<QuittingState>()
                .map(|state| state.is_quitting())
                .unwrap_or(false);
            if !is_quitting {
                api.prevent_close();
                let _ = hide_window.hide();
            }
        }
    });

    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default()
        .manage(QuittingState::new())
        .plugin(tauri_plugin_opener::init());

    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            focus_main_window(app);
        }));
    }

    #[cfg(all(target_os = "macos", not(debug_assertions)))]
    {
        builder =
            builder.plugin(tauri_plugin_localhost::Builder::new(LOCALHOST_MEDIA_PORT).build());
    }

    let app = builder
        .setup(|app| {
            let identifier = app.config().identifier.clone();
            let product_name = app
                .config()
                .product_name
                .clone()
                .unwrap_or_else(|| "Rapture".to_owned());

            let kek_service = DeviceKekService::new(identifier, Arc::new(OsKeyringBackend));
            app.manage(kek_service);

            setup_tray(app.handle(), &product_name)?;
            create_hardened_main_window(app.handle(), &product_name)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            open_external_url,
            update_badge_count,
            keyring_is_available,
            keyring_get_or_create_kek,
            keyring_get_kek,
            keyring_delete_kek,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Tauri desktop application");

    app.run(|app_handle, event| {
        #[cfg(target_os = "macos")]
        if let RunEvent::Reopen {
            has_visible_windows,
            ..
        } = event
        {
            if !has_visible_windows {
                focus_main_window(app_handle);
            }
        }

        if let RunEvent::ExitRequested { .. } = event {
            if let Some(quitting) = app_handle.try_state::<QuittingState>() {
                quitting.mark_quitting();
            }
        }
    });
}

#[cfg(test)]
mod config_tests {
    use serde_json::Value;

    fn parse_json(raw: &str) -> Value {
        serde_json::from_str(raw).expect("valid JSON")
    }

    #[test]
    fn tauri_overlays_are_valid_and_preserve_dual_brand_identifiers() {
        let base = parse_json(include_str!("../tauri.conf.json"));
        let rapture = parse_json(include_str!("../tauri.rapture.conf.json"));
        let frank = parse_json(include_str!("../tauri.frank.conf.json"));
        let store = parse_json(include_str!("../tauri.store.conf.json"));
        let direct = parse_json(include_str!("../tauri.direct.conf.json"));

        assert_eq!(base["identifier"], "im.rapture");
        assert_eq!(base["build"]["frontendDist"], "../dist/spa");
        assert_eq!(base["app"]["windows"][0]["create"], false);
        assert_eq!(rapture["productName"], "Rapture");
        assert_eq!(rapture["identifier"], "im.rapture");
        assert!(rapture["app"]["windows"].is_null());
        assert_eq!(frank["productName"], "Frank");
        assert_eq!(frank["identifier"], "org.cashweb.stamp");
        assert!(frank["app"]["windows"].is_null());
        assert_eq!(
            store["bundle"]["macOS"]["entitlements"],
            "entitlements.store.plist"
        );
        assert_eq!(
            direct["bundle"]["macOS"]["entitlements"],
            "entitlements.direct.plist"
        );
    }

    #[test]
    fn store_entitlements_and_info_plist_satisfy_mac_app_store_rules() {
        let store_entitlements = include_str!("../entitlements.store.plist");
        assert!(store_entitlements.contains("com.apple.security.app-sandbox"));
        assert!(store_entitlements.contains("com.apple.security.network.client"));
        assert!(store_entitlements.contains("com.apple.security.network.server"));
        assert!(store_entitlements.contains("com.apple.security.device.audio-input"));
        assert!(store_entitlements.contains("com.apple.security.device.camera"));
        assert!(store_entitlements.contains("keychain-access-groups"));
        assert!(store_entitlements.contains("7X8T87XZN3.$(CFBundleIdentifier)"));
        assert!(!store_entitlements.contains("allow-jit"));
        assert!(!store_entitlements.contains("disable-library-validation"));

        let direct_entitlements = include_str!("../entitlements.direct.plist");
        assert!(direct_entitlements.contains("7X8T87XZN3.$(CFBundleIdentifier)"));
        assert!(direct_entitlements.contains("com.apple.security.device.audio-input"));
        assert!(direct_entitlements.contains("com.apple.security.device.camera"));

        let info_store = include_str!("../Info.store.plist");
        assert!(info_store.contains("ITSAppUsesNonExemptEncryption"));
        assert!(info_store.contains("<false/>"));
        assert!(info_store.contains("NSMicrophoneUsageDescription"));
        assert!(info_store.contains("NSCameraUsageDescription"));

        let info_direct = include_str!("../Info.direct.plist");
        assert!(info_direct.contains("ITSAppUsesNonExemptEncryption"));
        assert!(info_direct.contains("<false/>"));
        assert!(info_direct.contains("NSMicrophoneUsageDescription"));
        assert!(info_direct.contains("NSCameraUsageDescription"));
    }

    #[test]
    fn default_capability_is_locked_to_local_main_window() {
        let cap = parse_json(include_str!("../capabilities/default.json"));
        assert_eq!(cap["local"], true);
        assert_eq!(cap["windows"], serde_json::json!(["main"]));
        assert!(cap.get("remote").is_none());
    }
}
