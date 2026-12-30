use std::ffi::{OsStr, OsString};
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

const CANCEL_PAYLOAD: &str =
    r#"{"version":1,"applied":false,"applyMode":"append","harmony":"complementary","strength":0,"pointColors":[]}"#;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionArgs {
    pub mode: String,
    pub input_path: Option<String>,
    pub output_path: Option<String>,
    pub batch_manifest_path: Option<String>,
    pub existing_state_path: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct BatchManifestItem {
    pub id: String,
    pub label: String,
    pub path: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct BatchManifest {
    pub version: u32,
    pub items: Vec<BatchManifestItem>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionState {
    pub args: SessionArgs,
    pub input_path: Option<PathBuf>,
    pub output_path: Option<PathBuf>,
    pub batch_manifest_path: Option<PathBuf>,
    pub existing_state_path: Option<PathBuf>,
}

fn is_known_flag(arg: &OsStr) -> bool {
    arg == OsStr::new("--input")
        || arg == OsStr::new("--output")
        || arg == OsStr::new("--batch-manifest")
        || arg == OsStr::new("--existing-state")
        || strip_flag_value(arg, "--input=").is_some()
        || strip_flag_value(arg, "--output=").is_some()
        || strip_flag_value(arg, "--batch-manifest=").is_some()
        || strip_flag_value(arg, "--existing-state=").is_some()
}

#[cfg(windows)]
fn strip_flag_value(arg: &OsStr, prefix: &str) -> Option<PathBuf> {
    use std::os::windows::ffi::{OsStrExt, OsStringExt};

    let wide: Vec<u16> = arg.encode_wide().collect();
    let prefix_wide: Vec<u16> = prefix.encode_utf16().collect();
    if wide.len() >= prefix_wide.len() && wide[..prefix_wide.len()] == prefix_wide[..] {
        let rest = &wide[prefix_wide.len()..];
        if rest.is_empty() {
            return None;
        }
        return Some(PathBuf::from(OsString::from_wide(rest)));
    }
    None
}

#[cfg(unix)]
fn strip_flag_value(arg: &OsStr, prefix: &str) -> Option<PathBuf> {
    use std::os::unix::ffi::OsStrExt;

    let bytes = arg.as_bytes();
    let prefix_bytes = prefix.as_bytes();
    if let Some(rest) = bytes.strip_prefix(prefix_bytes) {
        if rest.is_empty() {
            return None;
        }
        return Some(PathBuf::from(OsStr::from_bytes(rest)));
    }
    None
}

#[cfg(not(any(windows, unix)))]
fn strip_flag_value(arg: &OsStr, prefix: &str) -> Option<PathBuf> {
    arg.to_str()
        .and_then(|s| s.strip_prefix(prefix))
        .filter(|rest| !rest.is_empty())
        .map(PathBuf::from)
}

/// Parse `--input <path>` / `--input=<path>`, `--output <path>` / `--output=<path>`,
/// `--batch-manifest <path>` / `--batch-manifest=<path>`, and
/// `--existing-state <path>` / `--existing-state=<path>` from raw OS arguments
/// (without argv[0]), preserving spaces and non-ASCII Unicode paths.
pub fn parse_cli_args(args: impl IntoIterator<Item = OsString>) -> SessionState {
    let mut input_path: Option<PathBuf> = None;
    let mut output_path: Option<PathBuf> = None;
    let mut batch_manifest_path: Option<PathBuf> = None;
    let mut existing_state_path: Option<PathBuf> = None;

    let mut iter = args.into_iter().peekable();
    while let Some(arg) = iter.next() {
        if arg == OsStr::new("--input") {
            if let Some(next) = iter.peek() {
                if !next.is_empty() && !is_known_flag(next) {
                    input_path = iter.next().map(PathBuf::from);
                }
            }
        } else if let Some(val) = strip_flag_value(&arg, "--input=") {
            input_path = Some(val);
        } else if arg == OsStr::new("--output") {
            if let Some(next) = iter.peek() {
                if !next.is_empty() && !is_known_flag(next) {
                    output_path = iter.next().map(PathBuf::from);
                }
            }
        } else if let Some(val) = strip_flag_value(&arg, "--output=") {
            output_path = Some(val);
        } else if arg == OsStr::new("--batch-manifest") {
            if let Some(next) = iter.peek() {
                if !next.is_empty() && !is_known_flag(next) {
                    batch_manifest_path = iter.next().map(PathBuf::from);
                }
            }
        } else if let Some(val) = strip_flag_value(&arg, "--batch-manifest=") {
            batch_manifest_path = Some(val);
        } else if arg == OsStr::new("--existing-state") {
            if let Some(next) = iter.peek() {
                if !next.is_empty() && !is_known_flag(next) {
                    existing_state_path = iter.next().map(PathBuf::from);
                }
            }
        } else if let Some(val) = strip_flag_value(&arg, "--existing-state=") {
            existing_state_path = Some(val);
        }
    }

    let mode = if batch_manifest_path.is_some() && output_path.is_some() {
        "batch"
    } else if input_path.is_some() && output_path.is_some() {
        "lightroom"
    } else {
        "standalone"
    };

    let session_args = SessionArgs {
        mode: mode.to_string(),
        input_path: input_path
            .as_deref()
            .map(|p| p.to_string_lossy().into_owned()),
        output_path: output_path
            .as_deref()
            .map(|p| p.to_string_lossy().into_owned()),
        batch_manifest_path: batch_manifest_path
            .as_deref()
            .map(|p| p.to_string_lossy().into_owned()),
        existing_state_path: existing_state_path
            .as_deref()
            .map(|p| p.to_string_lossy().into_owned()),
    };

    SessionState {
        args: session_args,
        input_path,
        output_path,
        batch_manifest_path,
        existing_state_path,
    }
}

fn load_batch_manifest(path: &Path) -> Result<BatchManifest, String> {
    let contents = fs::read_to_string(path)
        .map_err(|e| format!("Failed to read batch manifest: {e}"))?;
    serde_json::from_str::<BatchManifest>(&contents)
        .map_err(|e| format!("Failed to parse batch manifest JSON: {e}"))
}

fn write_utf8_atomic(path: &Path, contents: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create output directory: {e}"))?;
        }
    }

    let tmp_name = match path.file_name() {
        Some(name) => {
            let mut tmp = name.to_os_string();
            tmp.push(".tmp");
            tmp
        }
        None => return Err("Output path has no file name".into()),
    };
    let tmp_path = path.with_file_name(tmp_name);

    fs::write(&tmp_path, contents.as_bytes()).map_err(|e| {
        let _ = fs::remove_file(&tmp_path);
        format!(
            "Failed to write temporary output file '{}': {e}",
            tmp_path.display()
        )
    })?;

    if let Err(e) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!(
            "Failed to atomically replace output file '{}' with '{}': {e}",
            path.display(),
            tmp_path.display()
        ));
    }

    Ok(())
}

#[tauri::command]
fn get_session_args(state: State<'_, SessionState>) -> SessionArgs {
    state.args.clone()
}

#[tauri::command]
fn read_batch_manifest(state: State<'_, SessionState>) -> Result<BatchManifest, String> {
    let manifest_path = state
        .batch_manifest_path
        .as_deref()
        .ok_or_else(|| "No batch manifest path configured".to_string())?;
    load_batch_manifest(manifest_path)
}

#[tauri::command]
fn read_existing_state(
    state: State<'_, SessionState>,
) -> Result<Option<serde_json::Value>, String> {
    let Some(path) = state.existing_state_path.as_deref() else {
        return Ok(None);
    };
    let contents = fs::read_to_string(path)
        .map_err(|e| format!("Failed to read existing state: {e}"))?;
    let val = serde_json::from_str::<serde_json::Value>(&contents)
        .map_err(|e| format!("Failed to parse existing state JSON: {e}"))?;
    Ok(Some(val))
}

#[tauri::command]
fn finish_session(
    app: AppHandle,
    state: State<'_, SessionState>,
    payload: String,
) -> Result<(), String> {
    let output_path = state
        .output_path
        .as_deref()
        .ok_or_else(|| "No output path configured (standalone mode)".to_string())?;

    serde_json::from_str::<serde_json::Value>(&payload)
        .map_err(|e| format!("Invalid JSON payload: {e}"))?;

    write_utf8_atomic(output_path, &payload)?;
    app.exit(0);
    Ok(())
}

#[tauri::command]
fn cancel_session(app: AppHandle, state: State<'_, SessionState>) -> Result<(), String> {
    if let Some(output_path) = state.output_path.as_deref() {
        if !output_path.exists() {
            if let Err(e) = write_utf8_atomic(output_path, CANCEL_PAYLOAD) {
                eprintln!(
                    "Warning: failed to write cancel payload to '{}': {e}",
                    output_path.display()
                );
            }
        }
    }
    app.exit(0);
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let session_state = parse_cli_args(std::env::args_os().skip(1));

    tauri::Builder::default()
        .manage(session_state)
        .setup(|app| {
            let state = app.state::<SessionState>();

            if let Some(input_path) = state.input_path.as_deref() {
                let _ = app.asset_protocol_scope().allow_file(input_path);
            }

            if state.args.mode == "batch" {
                if let Some(manifest_path) = state.batch_manifest_path.as_deref() {
                    if let Ok(manifest) = load_batch_manifest(manifest_path) {
                        let scope = app.asset_protocol_scope();
                        for item in &manifest.items {
                            if !item.path.is_empty() {
                                let item_path = Path::new(&item.path);
                                if item_path.is_file() {
                                    let _ = scope.allow_file(item_path);
                                }
                            }
                        }
                    }
                }
            }

            if state.args.mode == "lightroom" || state.args.mode == "batch" {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.set_always_on_top(true);
                    let _ = window.set_focus();
                }
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_session_args,
            read_batch_manifest,
            read_existing_state,
            finish_session,
            cancel_session
        ])
        .run(tauri::generate_context!())
        .expect("error while running ColorCode application");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn os_args(items: &[&str]) -> Vec<OsString> {
        items.iter().map(OsString::from).collect()
    }

    #[test]
    fn defaults_to_standalone_without_flags() {
        let state = parse_cli_args(os_args(&[]));
        assert_eq!(state.args.mode, "standalone");
        assert_eq!(state.args.input_path, None);
        assert_eq!(state.args.output_path, None);
        assert_eq!(state.args.batch_manifest_path, None);
        assert_eq!(state.input_path, None);
        assert_eq!(state.output_path, None);
        assert_eq!(state.batch_manifest_path, None);
    }

    #[test]
    fn parses_lightroom_mode_with_separate_flags() {
        let state = parse_cli_args(os_args(&[
            "--input",
            r"C:\Temp\cc_in.jpg",
            "--output",
            r"C:\Temp\cc_out.json",
        ]));
        assert_eq!(state.args.mode, "lightroom");
        assert_eq!(state.args.input_path.as_deref(), Some(r"C:\Temp\cc_in.jpg"));
        assert_eq!(
            state.args.output_path.as_deref(),
            Some(r"C:\Temp\cc_out.json")
        );
    }

    #[test]
    fn parses_equals_syntax_and_spaces() {
        let state = parse_cli_args(os_args(&[
            r"--input=C:\Temp\my test folder\in photo.jpg",
            r"--output=C:\Temp\my test folder\out result.json",
        ]));
        assert_eq!(state.args.mode, "lightroom");
        assert_eq!(
            state.args.input_path.as_deref(),
            Some(r"C:\Temp\my test folder\in photo.jpg")
        );
        assert_eq!(
            state.args.output_path.as_deref(),
            Some(r"C:\Temp\my test folder\out result.json")
        );
    }

    #[test]
    fn preserves_unicode_paths() {
        let input = r"C:\Users\写真家\Temp\café_日本語.jpg";
        let output = r"C:\Users\写真家\Temp\out_résultat.json";
        let state = parse_cli_args(os_args(&["--input", input, "--output", output]));
        assert_eq!(state.args.mode, "lightroom");
        assert_eq!(state.input_path, Some(PathBuf::from(input)));
        assert_eq!(state.output_path, Some(PathBuf::from(output)));
    }

    #[test]
    fn stays_standalone_when_only_input_is_given() {
        let state = parse_cli_args(os_args(&["--input", r"C:\Temp\preview.jpg"]));
        assert_eq!(state.args.mode, "standalone");
        assert_eq!(
            state.args.input_path.as_deref(),
            Some(r"C:\Temp\preview.jpg")
        );
        assert_eq!(state.args.output_path, None);
    }

    #[test]
    fn stays_standalone_when_only_output_is_given() {
        let state = parse_cli_args(os_args(&["--output", r"C:\Temp\out.json"]));
        assert_eq!(state.args.mode, "standalone");
        assert_eq!(state.args.input_path, None);
        assert_eq!(state.args.output_path.as_deref(), Some(r"C:\Temp\out.json"));
    }

    #[test]
    fn handles_missing_flag_values_safely() {
        let state = parse_cli_args(os_args(&["--input", "--output", r"C:\Temp\out.json"]));
        assert_eq!(state.args.mode, "standalone");
        assert_eq!(state.args.input_path, None);
        assert_eq!(state.args.output_path.as_deref(), Some(r"C:\Temp\out.json"));

        let trailing = parse_cli_args(os_args(&["--input"]));
        assert_eq!(trailing.args.mode, "standalone");
        assert_eq!(trailing.args.input_path, None);

        let empty_eq = parse_cli_args(os_args(&["--input=", "--output="]));
        assert_eq!(empty_eq.args.mode, "standalone");
        assert_eq!(empty_eq.args.input_path, None);
        assert_eq!(empty_eq.args.output_path, None);
    }

    #[test]
    fn ignores_unknown_flags() {
        let state = parse_cli_args(os_args(&[
            "--debug",
            "--input",
            r"C:\Temp\in.jpg",
            "extra",
            "--output=C:\\Temp\\out.json",
        ]));
        assert_eq!(state.args.mode, "lightroom");
        assert_eq!(state.args.input_path.as_deref(), Some(r"C:\Temp\in.jpg"));
        assert_eq!(state.args.output_path.as_deref(), Some(r"C:\Temp\out.json"));
        assert_eq!(state.args.batch_manifest_path, None);
    }

    #[test]
    fn parses_batch_mode_with_separate_flags() {
        let state = parse_cli_args(os_args(&[
            "--batch-manifest",
            r"C:\Temp\cc_batch_manifest.json",
            "--output",
            r"C:\Temp\cc_out.json",
        ]));
        assert_eq!(state.args.mode, "batch");
        assert_eq!(
            state.args.batch_manifest_path.as_deref(),
            Some(r"C:\Temp\cc_batch_manifest.json")
        );
        assert_eq!(
            state.args.output_path.as_deref(),
            Some(r"C:\Temp\cc_out.json")
        );
        assert_eq!(state.args.input_path, None);
    }

    #[test]
    fn parses_batch_mode_equals_syntax_and_unicode() {
        let manifest = r"C:\Users\写真家\my folder\manifest_café.json";
        let output = r"C:\Users\写真家\my folder\out_résultat.json";
        let state = parse_cli_args(os_args(&[
            &format!("--batch-manifest={manifest}"),
            &format!("--output={output}"),
        ]));
        assert_eq!(state.args.mode, "batch");
        assert_eq!(state.batch_manifest_path, Some(PathBuf::from(manifest)));
        assert_eq!(state.output_path, Some(PathBuf::from(output)));
    }

    #[test]
    fn stays_standalone_when_only_batch_manifest_is_given() {
        let state = parse_cli_args(os_args(&[
            "--batch-manifest",
            r"C:\Temp\cc_batch_manifest.json",
        ]));
        assert_eq!(state.args.mode, "standalone");
        assert_eq!(
            state.args.batch_manifest_path.as_deref(),
            Some(r"C:\Temp\cc_batch_manifest.json")
        );
        assert_eq!(state.args.output_path, None);
    }

    #[test]
    fn batch_manifest_missing_value_handled_safely() {
        let state = parse_cli_args(os_args(&[
            "--batch-manifest",
            "--output",
            r"C:\Temp\out.json",
        ]));
        assert_eq!(state.args.mode, "standalone");
        assert_eq!(state.args.batch_manifest_path, None);
        assert_eq!(state.args.output_path.as_deref(), Some(r"C:\Temp\out.json"));

        let empty_eq = parse_cli_args(os_args(&["--batch-manifest=", "--output="]));
        assert_eq!(empty_eq.args.mode, "standalone");
        assert_eq!(empty_eq.args.batch_manifest_path, None);
        assert_eq!(empty_eq.args.output_path, None);
    }

    #[test]
    fn batch_mode_takes_precedence_over_input_flag() {
        let state = parse_cli_args(os_args(&[
            "--input",
            r"C:\Temp\in.jpg",
            "--batch-manifest",
            r"C:\Temp\manifest.json",
            "--output",
            r"C:\Temp\out.json",
        ]));
        assert_eq!(state.args.mode, "batch");
        assert_eq!(
            state.args.batch_manifest_path.as_deref(),
            Some(r"C:\Temp\manifest.json")
        );
    }

    #[test]
    fn load_batch_manifest_parses_valid_json() {
        let tmp = std::env::temp_dir().join(format!(
            "colorcode_manifest_test_{}.json",
            std::process::id()
        ));
        let raw = r#"{"version":1,"items":[{"id":"101","label":"DSC_0001.NEF","path":"C:\\Temp\\a.jpg"}]}"#;
        fs::write(&tmp, raw).expect("write test manifest");
        let parsed = load_batch_manifest(&tmp).expect("parse test manifest");
        let _ = fs::remove_file(&tmp);

        assert_eq!(parsed.version, 1);
        assert_eq!(parsed.items.len(), 1);
        assert_eq!(parsed.items[0].id, "101");
        assert_eq!(parsed.items[0].label, "DSC_0001.NEF");
        assert_eq!(parsed.items[0].path, r"C:\Temp\a.jpg");
    }

    #[test]
    fn write_utf8_atomic_replaces_file_and_cleans_tmp() {
        let dir = std::env::temp_dir().join(format!(
            "colorcode_atomic_ok_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        let path = dir.join("out.json");
        let tmp_path = dir.join("out.json.tmp");

        write_utf8_atomic(&path, r#"{"v":1}"#).expect("initial write");
        assert_eq!(fs::read_to_string(&path).unwrap(), r#"{"v":1}"#);
        assert!(!tmp_path.exists());

        write_utf8_atomic(&path, r#"{"v":2}"#).expect("overwrite");
        assert_eq!(fs::read_to_string(&path).unwrap(), r#"{"v":2}"#);
        assert!(!tmp_path.exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn write_utf8_atomic_propagates_tmp_write_error_without_corrupting_target() {
        let dir = std::env::temp_dir().join(format!(
            "colorcode_atomic_err_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create test dir");

        let path = dir.join("out.json");
        let tmp_dir = dir.join("out.json.tmp");
        fs::write(&path, r#"{"original":true}"#).expect("write original");
        fs::create_dir(&tmp_dir).expect("create blocking tmp dir");

        let err = write_utf8_atomic(&path, r#"{"updated":true}"#).unwrap_err();
        assert!(err.contains("Failed to write temporary output file"));
        assert_eq!(fs::read_to_string(&path).unwrap(), r#"{"original":true}"#);

        let _ = fs::remove_dir_all(&dir);
    }
}
