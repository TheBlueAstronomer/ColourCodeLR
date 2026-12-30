# ColorCode for Lightroom Classic

A lightweight, local-only color-harmony companion for **Adobe Lightroom Classic** (v13.0+).

ColorCode extracts a photo's dominant colors in OKLab space, plots them on an interactive RYB/RGB wheel, ranks classic color harmonies by least disruption, previews edits live with WebGL2, and sends non-destructive **Point Color** (`PointColors`) or **Color Mixer** adjustments back to Lightroom Classic.

![ColorCode workspace showing the Sunset Valley sample scene, RYB color wheel, harmony picker, and swatch controls](docs/screenshots/workspace.png)

## Highlights

- **Perceptual Color Extraction** — OKLab palette extraction with skin-tone detection, pinning, custom hex picking, and Lightroom duplicate-merge detection.
- **Interactive Harmony Engine** — Ranks Complementary, Square, Split-Complementary, Triadic, Analogous, and Monochromatic schemes by smallest required hue shift, plus **Reference Match** and **Saved Looks**.
- **Live WebGL2 Preview** — Instant `Before` / `After` / `Split` comparison (or hold `Space` to peek original) with neutral dark, mid-gray, or light backdrops.
- **Non-Destructive Lightroom Bridge** — Applies adjustments via `Point Color` or `Color Mixer` (`append` or `replace`), exports `.XMP` presets, or copies bridge JSON directly.
- **Batch & Series Cohesion** — Load multiple frames to keep palette harmony consistent across a set.

![Split compare preview showing BEFORE vs AFTER under the Analogous harmony with Point Color target selected](docs/screenshots/split-compare.png)

## Quick Start

```bash
npm install
npm run dev          # Standalone web mode at http://localhost:1420
npm run typecheck    # TypeScript check
npm test             # Vitest unit tests
npm run build        # Production build (dist/)
```

In standalone mode, drop any image (or click **Load sample scene**) to experiment with harmonies, skin protection, live preview, **Copy JSON**, and **Export .XMP**.

## Building the Desktop App (Tauri v2)

Requires [Rust](https://rustup.rs/), MSVC C++ Build Tools (Windows), and WebView2.

```bash
cargo test --manifest-path src-tauri/Cargo.toml
npx tauri build
```

See [src-tauri/README.md](src-tauri/README.md) for platform details.

## Installing the Lightroom Classic Plugin

1. Open Lightroom Classic (13.0+) → **File → Plug-in Manager...**
2. Click **Add** and select `ColorCode.lrplugin/`.
3. Point it to the compiled `colorcode.exe` (Windows) or app binary (macOS).
4. Select a photo and run **File → Plug-in Extras → ColorCode...**.

See [ColorCode.lrplugin/README.md](ColorCode.lrplugin/README.md) for setup notes and calibration.

## Project Structure

| Path | Purpose |
| :--- | :--- |
| `src/engine/` | Pure TypeScript color engine (OKLab, RYB wheel, harmonies, reference match, guardrails, XMP/Point Color serialization) + Web Worker |
| `src/renderer/` | WebGL2 Point Color preview shader |
| `src/components/` | Color-neutral darkroom UI (wheel, preview canvas, harmony picker, swatch list, looks, series strip) |
| `src/hooks/` | Engine worker & Tauri IPC session hooks |
| `src-tauri/` | Tauri v2 Rust desktop shell |
| `ColorCode.lrplugin/` | Lightroom Classic Lua 5.1 bridge plugin |
| `calibration/` | Color calibration chart & measurement script |
| `tests/engine/` | Vitest unit tests for color math and serialization |

## Shortcuts

- **Hold `Space`** — Peek original image
- **`Enter`** — Apply to Lightroom (bridge mode)
- **`Escape`** — Cancel and close (bridge mode)
