// Ukrywa okno konsoli w wersji release na Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[macro_use]
mod i18n;

mod about;
mod audio;
mod ffmpeg;
mod imaging;
mod matte;
mod media;
mod render;
mod segment;
#[cfg(windows)]
mod wic;

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        // Okno ładuje wyłącznie własne pliki aplikacji, więc mikrofonowi (zakładka Dźwięk)
        // zezwalamy bez okienka WebView2. Zgoda Windows (Prywatność → Mikrofon) nadal obowiązuje.
        .on_permission_request(|_, kind| match kind {
            tauri::webview::PermissionKind::Microphone => tauri::webview::PermissionResponse::Allow,
            _ => tauri::webview::PermissionResponse::Default,
        })
        .invoke_handler(tauri::generate_handler![
            about::open_support_page,
            i18n::set_language,
            audio::audio_load,
            audio::ffmpeg_status,
            ffmpeg::ffmpeg_cancel,
            audio::audio_save,
            audio::audio_denoise,
            audio::audio_temp_path,
            imaging::load_image,
            imaging::save_image,
            media::media_probe,
            media::media_proxy,
            media::media_thumbs,
            media::media_waveform,
            render::audio_export,
            render::reveal_in_folder,
            render::unique_path,
            render::video_encoders,
            render::video_export,
            render::video_frame,
            segment::bg_models,
            segment::download_bg_model,
            segment::remove_background,
        ])
        .build(tauri::generate_context!())
        .expect("błąd podczas uruchamiania Cut Cut")
        .run(|_, event| {
            // Zamknięcie programu przerywa eksport i inne zadania FFmpeg.
            if let tauri::RunEvent::Exit = event {
                ffmpeg::kill_all();
            }
        });
}
