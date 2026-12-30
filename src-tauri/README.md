# ColorCode Tauri v2 Shell

Minimal Rust/Tauri v2 wrapper for ColorCode for Lightroom Classic.

## Prerequisites (Windows)

- **Rustup** with the `stable-x86_64-pc-windows-msvc` toolchain (`rustup` / `cargo`)
- **Visual Studio Build Tools** with the *Desktop development with C++* workload (MSVC linker + Windows SDK)
- **WebView2 Runtime** (pre-installed on Windows 11 and current Windows 10)
- **Node.js** + npm dependencies installed at the repo root (`npm install`)

## Commands

Run from the repository root (`e:\Projects\ColourCodeLR`):

```bash
# Run Rust CLI-parsing unit tests
cargo test --manifest-path src-tauri/Cargo.toml

# Development shell (starts Vite dev server on http://localhost:1420)
npx tauri dev

# Release build (outputs src-tauri/target/release/colorcode.exe and installers)
npx tauri build
```

## CLI Contract

```text
colorcode.exe [--input <path> | --input=<path>] [--output <path> | --output=<path>]
```

- **Lightroom bridge mode:** activated when both `--input` and `--output` are supplied. The window opens `alwaysOnTop`, focuses itself, and dynamically permits the input image file in Tauri's `assetProtocol` scope (even if located outside `$TEMP`).
- **Standalone mode:** activated when either flag is omitted. Opens without error and does not set `alwaysOnTop`.

## IPC Commands

- `get_session_args() -> SessionArgs` (`{ mode, inputPath, outputPath }`)
- `finish_session(payload: string) -> Promise<void>` (validates JSON, writes UTF-8 atomically to `outputPath`, exits with code `0`)
- `cancel_session() -> Promise<void>` (writes a minimal `applied: false` JSON payload if `outputPath` is set and absent, exits with code `0`)

Closing the window via the OS `X` button exits cleanly with code `0` without writing `applied: true`.

## Notes to Verify on First Compile

`rustc` / `cargo` was not installed when this scaffold was authored. On the first build, double-check:
1. `tauri` / `tauri-build` resolve cleanly with `features = ["protocol-asset"]`.
2. `capabilities/default.json` permissions match the resolved Tauri v2 schema generated under `src-tauri/gen/schemas/desktop-schema.json`.
3. `src-tauri/icons/` placeholder icons satisfy bundler checks on Windows (`icon.ico`) and macOS (`icon.icns`).
