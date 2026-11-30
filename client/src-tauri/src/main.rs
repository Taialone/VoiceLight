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
use xcap::Monitor;

struct CaptureState {
    running: Arc<AtomicBool>,
    latest_jpeg: Arc<Mutex<Vec<u8>>>,
}

#[derive(Serialize)]
struct MonitorInfo {
    id: u32,
    name: String,
    width: u32,
    height: u32,
    is_primary: bool,
}

#[tauri::command]
fn list_monitors() -> Result<Vec<MonitorInfo>, String> {
    let monitors = Monitor::all().map_err(|e| e.to_string())?;
    Ok(monitors
        .into_iter()
        .filter_map(|m| {
            Some(MonitorInfo {
                id: m.id().ok()?,
                name: m.name().ok()?,
                width: m.width().ok()?,
                height: m.height().ok()?,
                is_primary: m.is_primary().unwrap_or(false),
            })
        })
        .collect())
}

#[tauri::command]
fn start_native_capture(state: State<CaptureState>, monitor_id: Option<u32>) -> Result<(), String> {
    state.running.store(false, Ordering::SeqCst);
    std::thread::sleep(Duration::from_millis(50));

    let monitors = Monitor::all().map_err(|e| e.to_string())?;
    let target = monitors
        .into_iter()
        .find(|m| match monitor_id {
            Some(id) => m.id().ok() == Some(id),
            None => m.is_primary().unwrap_or(false),
        })
        .or_else(|| Monitor::all().ok().and_then(|mut v| v.pop()))
        .ok_or_else(|| "No monitor found".to_string())?;

    let target_id = target.id().map_err(|e| e.to_string())?;
    let running = state.running.clone();
    let latest_jpeg = state.latest_jpeg.clone();
    running.store(true, Ordering::SeqCst);

    std::thread::spawn(move || {
        let Ok(monitors) = Monitor::all() else { return };
        let Some(target) = monitors.into_iter().find(|m| m.id().ok() == Some(target_id)) else {
            return;
        };
        let frame_budget = Duration::from_millis(41); // ~24 fps
        while running.load(Ordering::Relaxed) {
            let t0 = Instant::now();
            if let Ok(rgba) = target.capture_image() {
                let mut dyn_img = DynamicImage::ImageRgba8(rgba);
                let w = dyn_img.width();
                let h = dyn_img.height();
                if w > 1280 {
                    let new_h = (h as u64 * 1280 / w as u64).max(1) as u32;
                    dyn_img = dyn_img.resize(1280, new_h, FilterType::Triangle);
                }
                let rgb = dyn_img.to_rgb8();
                let mut buf = Vec::with_capacity(64 * 1024);
                let mut enc = JpegEncoder::new_with_quality(&mut buf, 72);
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

fn main() {
    let capture_state = CaptureState {
        running: Arc::new(AtomicBool::new(false)),
        latest_jpeg: Arc::new(Mutex::new(Vec::new())),
    };

    tauri::Builder::default()
        .manage(capture_state)
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            list_monitors,
            start_native_capture,
            get_native_frame,
            stop_native_capture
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
