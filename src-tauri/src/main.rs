// Ukrywa okno konsoli w wersji release na Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod audio;
mod ffmpeg;
mod imaging;
mod matte;
mod segment;
#[cfg(windows)]
mod wic;

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            audio::audio_load,
            audio::ffmpeg_status,
            audio::audio_save,
            audio::audio_denoise,
            audio::audio_temp_path,
            imaging::load_image,
            imaging::save_image,
            segment::bg_models,
            segment::download_bg_model,
            segment::remove_background,
        ])
        .run(tauri::generate_context!())
        .expect("błąd podczas uruchamiania Cut Cut");
}
