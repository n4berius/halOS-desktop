fn main() {
    // Only what the page may call gets a permission here. The rest is for the app's Rust alone.
    tauri_plugin::Builder::new(&["scan"])
        .android_path("android")
        .build();
}
