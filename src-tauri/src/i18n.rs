//! Język komunikatów błędów zwracanych do interfejsu (polski / angielski).
//! Interfejs ustawia go przy starcie komendą `set_language`; domyślnie polski.

use std::sync::atomic::{AtomicBool, Ordering};

static ENGLISH: AtomicBool = AtomicBool::new(false);

pub fn english() -> bool {
    ENGLISH.load(Ordering::Relaxed)
}

#[tauri::command]
pub fn set_language(lang: String) {
    ENGLISH.store(lang == "en", Ordering::Relaxed);
}

/// `tr!("Tekst {x}", "Text {x}")` – `format!` w języku interfejsu (zwraca `String`).
/// Dostępne w całym crate dzięki `#[macro_use] mod i18n;` w main.rs.
macro_rules! tr {
    ($pl:literal, $en:literal $(, $arg:expr)* $(,)?) => {
        if $crate::i18n::english() { format!($en $(, $arg)*) } else { format!($pl $(, $arg)*) }
    };
}
