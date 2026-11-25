// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // On a fractionally scaled Wayland output WebKitGTK can map pointer events
    // into the wrong coordinate space, so clicks land beside the cursor. The
    // owner's rss_tauri and stock_analysis projects on the same machine
    // settled on GDK_SCALE=1, set before GTK initialises (inside `run()`).
    // If controls still drift from the cursor, also set GDK_BACKEND=x11 here.
    #[cfg(target_os = "linux")]
    {
        // SAFETY: main() is still single-threaded at this point.
        unsafe { std::env::set_var("GDK_SCALE", "1") };
    }

    pourx_lib::run()
}
