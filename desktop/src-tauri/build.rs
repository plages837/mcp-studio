fn main() {
    println!("cargo::rustc-check-cfg=cfg(has_embedded_server)");
    println!("cargo:rerun-if-changed=embedded/server.cjs");
    println!("cargo:rerun-if-changed=embedded/app/index.html");
    println!("cargo:rerun-if-changed=embedded/app/app.js");
    println!("cargo:rerun-if-changed=embedded/app/styles.css");
    if std::path::Path::new("embedded/server.cjs").is_file() {
        println!("cargo:rustc-cfg=has_embedded_server");
    }
    tauri_build::build()
}
