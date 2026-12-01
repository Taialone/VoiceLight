#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use image::{codecs::jpeg::JpegEncoder, imageops::FilterType, DynamicImage};
use serde::Serialize;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::{Duration, Instant};
use tauri::{ipc::Response, State};
use tauri_plugin_updater::UpdaterExt;
use xcap::{Monitor, Window};

struct CaptureState {
    running: Arc<AtomicBool>,
    latest_jpeg: Arc<Mutex<Vec<u8>>>,
}

#[derive(Serialize)]
struct CaptureSource {
    kind: String, // "monitor" | "window"
    id: u32,
    title: String,
    subtitle: String,
}

#[tauri::command]
fn list_capture_sources() -> Result<Vec<CaptureSource>, String> {
    let mut out = Vec::new();
    if let Ok(monitors) = Monitor::all() {
        for (idx, m) in monitors.into_iter().enumerate() {
            let Ok(id) = m.id() else { continue };
            let w = m.width().unwrap_or(0);
            let h = m.height().unwrap_or(0);
            let primary = m.is_primary().unwrap_or(false);
            out.push(CaptureSource {
                kind: "monitor".to_string(),
                id,
                title: format!("Màn hình {}{}", idx + 1, if primary { " (Chính)" } else { "" }),
                subtitle: format!("{w}×{h}"),
            });
        }
    }

    if let Ok(windows) = Window::all() {
        for win in windows {
            if win.is_minimized().unwrap_or(false) {
                continue;
            }
            let Ok(id) = win.id() else { continue };
            let title = win.title().unwrap_or_default();
            let app = win.app_name().unwrap_or_default();
            let w = win.width().unwrap_or(0);
            let h = win.height().unwrap_or(0);
            if title.trim().is_empty() || w < 120 || h < 120 {
                continue;
            }
            out.push(CaptureSource {
                kind: "window".to_string(),
                id,
                title,
                subtitle: if app.is_empty() {
                    format!("{w}×{h}")
                } else {
                    format!("{app} • {w}×{h}")
                },
            });
        }
    }

    Ok(out)
}

#[tauri::command]
fn start_native_capture(state: State<CaptureState>, kind: String, id: u32) -> Result<(), String> {
    state.running.store(false, Ordering::SeqCst);
    std::thread::sleep(Duration::from_millis(50));

    let running = state.running.clone();
    let latest_jpeg = state.latest_jpeg.clone();
    running.store(true, Ordering::SeqCst);

    std::thread::spawn(move || {
        let monitor = if kind == "monitor" {
            Monitor::all()
                .ok()
                .and_then(|v| v.into_iter().find(|m| m.id().ok() == Some(id)))
        } else {
            None
        };
        let window = if kind == "window" {
            Window::all()
                .ok()
                .and_then(|v| v.into_iter().find(|w| w.id().ok() == Some(id)))
        } else {
            None
        };

        if monitor.is_none() && window.is_none() {
            running.store(false, Ordering::SeqCst);
            return;
        }

        let frame_budget = Duration::from_millis(33); // ~30 fps
        while running.load(Ordering::Relaxed) {
            let t0 = Instant::now();
            let captured = if let Some(ref m) = monitor {
                m.capture_image().ok()
            } else if let Some(ref w) = window {
                w.capture_image().ok()
            } else {
                None
            };

            if let Some(rgba) = captured {
                let mut dyn_img = DynamicImage::ImageRgba8(rgba);
                let w = dyn_img.width();
                let h = dyn_img.height();
                if w > 1920 {
                    let new_h = (h as u64 * 1920 / w as u64).max(1) as u32;
                    dyn_img = dyn_img.resize(1920, new_h, FilterType::CatmullRom);
                }
                let rgb = dyn_img.to_rgb8();
                let mut buf = Vec::with_capacity(192 * 1024);
                let mut enc = JpegEncoder::new_with_quality(&mut buf, 90);
                if enc.encode_image(&rgb).is_ok() {
                    if let Ok(mut guard) = latest_jpeg.lock() {
                        *guard = buf;
                    }
                }
            }

            let elapsed = t0.elapsed();
            if elapsed < frame_budget {
                std::thread::sleep(frame_budget - elapsed);
            }
        }
    });

    Ok(())
}

#[tauri::command]
fn get_native_frame(state: State<CaptureState>) -> Response {
    let bytes = state
        .latest_jpeg
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    Response::new(bytes)
}

#[tauri::command]
fn stop_native_capture(state: State<CaptureState>) {
    state.running.store(false, Ordering::SeqCst);
    if let Ok(mut guard) = state.latest_jpeg.lock() {
        guard.clear();
    }
}

#[tauri::command]
fn get_app_version(app: tauri::AppHandle) -> String {
    app.package_info().version.to_string()
}

#[tauri::command]
async fn check_update(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let updater = app.updater().map_err(|e| e.to_string())?;
    let update = updater.check().await.map_err(|e| e.to_string())?;
    Ok(update.map(|u| u.version))
}

#[tauri::command]
async fn install_update(app: tauri::AppHandle) -> Result<(), String> {
    let updater = app.updater().map_err(|e| e.to_string())?;
    if let Some(update) = updater.check().await.map_err(|e| e.to_string())? {
        update
            .download_and_install(|_, _| {}, || {})
            .await
            .map_err(|e| e.to_string())?;
        app.restart();
    }
    Ok(())
}

fn main() {
    let capture_state = CaptureState {
        running: Arc::new(AtomicBool::new(false)),
        latest_jpeg: Arc::new(Mutex::new(Vec::new())),
    };

    tauri::Builder::default()
        .manage(capture_state)
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            list_capture_sources,
            start_native_capture,
            get_native_frame,
            stop_native_capture,
            get_app_version,
            check_update,
            install_update
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                if let Ok(updater) = handle.updater() {
                    if let Ok(Some(update)) = updater.check().await {
                        if update.download_and_install(|_, _| {}, || {}).await.is_ok() {
                            handle.restart();
                        }
                    }
                }
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running VoiceLight");
}
