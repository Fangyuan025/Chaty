/// The agent loop built for editors' sessions (`npm run build:acp`), put
/// into the program. Not built — a check of the Rust alone — it is empty, and
/// the program says so when asked to run it.
fn embed_agent() {
    let built = std::path::Path::new("../dist-acp/agent.js");
    println!("cargo:rerun-if-changed=../dist-acp/agent.js");
    let source = std::fs::read_to_string(built).unwrap_or_default();
    let out = std::path::PathBuf::from(std::env::var("OUT_DIR").unwrap());
    std::fs::write(out.join("acp_agent.js"), source).unwrap();
    std::fs::write(
        out.join("acp_agent.rs"),
        "const AGENT: &str = include_str!(concat!(env!(\"OUT_DIR\"), \"/acp_agent.js\"));\n",
    )
    .unwrap();
}

/// The programs that also run away from the app's libraries.
#[cfg(any(windows, target_os = "macos"))]
const ALONE: [&str; 2] = ["chaty-llama", "chaty-headless"];

fn main() {
    embed_agent();
    // macOS: make the binary look for the sherpa-onnx / ONNX Runtime dylibs
    // next to itself and in the bundled Frameworks dir, so voice works from
    // inside the .app (sherpa-rs links them by install-name at build time).
    #[cfg(target_os = "macos")]
    {
        println!("cargo:rustc-link-arg=-Wl,-rpath,@executable_path");
        println!("cargo:rustc-link-arg=-Wl,-rpath,@executable_path/../Frameworks");
        println!("cargo:rustc-link-arg=-Wl,-rpath,@loader_path");
        // chaty-llama and chaty-headless link the same library but use none of
        // the voice code: without this they would still name the ONNX Runtime
        // and sherpa dylibs, and a runtime pack of the one, or the archive an
        // editor runs the other from — both nowhere near the app's Frameworks
        // — would not start.
        for bin in ALONE {
            println!("cargo:rustc-link-arg-bin={bin}=-Wl,-dead_strip_dylibs");
            // The linker keeps sherpa's dylib all the same (no symbol comes
            // from it); weak, a missing one is no reason not to start.
            println!("cargo:rustc-link-arg-bin={bin}=-Wl,-weak-lsherpa-onnx-c-api");
        }
    }
    // Windows: the same voice DLLs, delay-loaded — fetched on a first call
    // that neither ever makes, so they start without them.
    // (Linux: scripts/standalone.sh.)
    #[cfg(windows)]
    for bin in ALONE {
        for dll in ["sherpa-onnx-c-api.dll", "sherpa-onnx-cxx-api.dll", "onnxruntime.dll", "cargs.dll"] {
            println!("cargo:rustc-link-arg-bin={bin}=/DELAYLOAD:{dll}");
        }
        println!("cargo:rustc-link-arg-bin={bin}=delayimp.lib");
    }

    tauri_build::build()
}
