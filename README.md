# ColorCode for Lightroom Classic

A lightweight, local-only color-harmony companion for **Adobe Lightroom Classic** (v13.0+).

ColorCode extracts a photo's dominant colors in OKLab space, plots them on an interactive RYB/RGB wheel, ranks classic color harmonies by least disruption, previews edits live with WebGL2, and sends non-destructive **Point Color** (`PointColors`) or **Color Mixer** adjustments back to Lightroom Classic.

![ColorCode running in Lightroom Classic Bridge mode with the RGB color wheel, harmony picker, and Apply to Lightroom controls](docs/screenshots/workspace.jpg)

## Highlights

- **Perceptual Color Extraction** — OKLab palette extraction with skin-tone protection, pinning, custom hex picking, and Lightroom duplicate-merge detection.
- **Interactive Harmony Engine** — Ranks Triadic, Split-Complementary, Square, Complementary, Analogous, and Monochromatic schemes by smallest required hue shift, plus **Auto grade** and **Saved Looks**.
- **Reference Match** — Match any photo's palette and shadow/midtone/highlight tint balance to a reference image.
- **Live WebGL2 Preview** — Instant `Before` / `After` / `Split` comparison (hold `Space` to peek original, `R` to peek reference) on dark, mid-gray, or light backdrops.
- **Non-Destructive Lightroom Bridge** — Applies adjustments via `Point Color` or `Color Mixer` (`append` or `replace`), exports `.XMP` presets, or copies bridge JSON directly.

### Color Wheel Modes (`Tones` vs `Pure Hue`)

| Tones View | Pure Hue View |
| :---: | :---: |
| ![RGB wheel in Tones view](docs/screenshots/wheel-tones.jpg) | ![RGB wheel in Pure Hue view](docs/screenshots/wheel-pure-hue.jpg) |

### Split Compare & Reference Match

![Split before and after preview in Harmony mode with Triadic selected and Auto grade enabled](docs/screenshots/harmony-split.jpg)

| Reference Match Preview | Zone Tint Delta |
| :---: | :---: |
| ![Split before and after preview in Reference Match mode](docs/screenshots/reference-match.jpg) | ![Reference Match card showing palette swatches and shadow, midtone, and highlight tint deltas](docs/screenshots/panel-reference.jpg) |

## Quick Start

```bash
npm install
npm run dev          # Standalone web mode at http://localhost:1420
npm run typecheck    # TypeScript check
npm test             # Vitest unit tests
npm run build        # Production build (dist/)
```

In standalone mode, drop any image (or click **Load sample scene**) to experiment with harmonies, skin protection, live preview, **Copy JSON**, and **Export .XMP**.

## Building & Installing

Download prebuilt **Windows**, **macOS**, and `ColorCode.lrplugin.zip` artifacts from the latest [GitHub Release](../../releases/latest) (each artifact includes a `.sha256` checksum and Sigstore build provenance attestation).

> **Note:** Releases are attested via Sigstore (`gh attestation verify`), not commercial OS code-signing certificates yet, so Windows SmartScreen or macOS Gatekeeper may show an unrecognized-app prompt on first launch.

To build locally (requires [Rust](https://rustup.rs/), MSVC C++ Build Tools on Windows, and WebView2):

```bash
cargo test --manifest-path src-tauri/Cargo.toml
npx tauri build
```

To install the plugin in Lightroom Classic (13.0+):

1. Open **File → Plug-in Manager...** → **Add** and select `ColorCode.lrplugin/`.
2. Point it to `colorcode.exe` (Windows) or the `.app` bundle (macOS).
3. Select a photo and run **File → Plug-in Extras → ColorCode...**.

See [ColorCode.lrplugin/README.md](ColorCode.lrplugin/README.md), [src-tauri/README.md](src-tauri/README.md), and [docs/RELEASING.md](docs/RELEASING.md) for details.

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
- **Hold `R`** — Peek reference image (Reference Match mode)
- **`Enter`** — Apply to Lightroom (bridge mode)
- **`Escape`** — Cancel and close (bridge mode)
