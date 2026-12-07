//! Okno „O programie”: strona dobrowolnego wsparcia projektu.

/// Jedyny adres, jaki aplikacja otwiera w przeglądarce – interfejs nie przekazuje URL-a.
pub const SUPPORT_URL: &str = "https://coffee.to/czako";

/// Otwiera stronę wsparcia w domyślnej przeglądarce.
#[tauri::command]
pub fn open_support_page() -> Result<(), String> {
    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe")
            .arg(SUPPORT_URL)
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    {
        Ok(())
    }
}
