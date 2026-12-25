use std::env;
use std::fs;
use std::path::PathBuf;
use std::process::Command;

fn main() {
    println!("cargo:rerun-if-changed=app.manifest");
    println!("cargo:rerun-if-changed=app.rc");

    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }

    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR not set"));
    let manifest_dst = out_dir.join("app.manifest");
    let rc_dst = out_dir.join("app.rc");
    let obj_dst = out_dir.join("app_res.o");

    fs::copy("app.manifest", &manifest_dst).expect("failed to copy app.manifest");
    fs::copy("app.rc", &rc_dst).expect("failed to copy app.rc");

    // Run windres inside OUT_DIR with relative filenames so spaces in workspace path never break gcc preprocessor
    let status = Command::new("windres")
        .current_dir(&out_dir)
        .args(["app.rc", "-O", "coff", "-o", "app_res.o"])
        .status()
        .expect("failed to invoke windres — ensure MinGW/WinLibs is on PATH");
    assert!(status.success(), "windres failed with status: {status}");

    println!("cargo:rustc-link-arg={}", obj_dst.display());
}
