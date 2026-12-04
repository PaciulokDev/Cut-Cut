// Ukrywa okno konsoli w wersji release na Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod audio;
mod ffmpeg;
mod imaging;
mod matte;
mod render;
mod segment;
#[cfg(windows)]
mod wic;

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            audio::audio_load,
            audio::ffmpeg_status,
            imaging::load_image,
            imaging::save_image,
            segment::bg_models,
            segment::download_bg_model,
            segment::remove_background,
        ])
        .run(tauri::generate_context!())
        .expect("błąd podczas uruchamiania Cut Cut");
}
