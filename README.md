# ColorCode for Lightroom Classic

A lightweight, local-only color-harmony companion for **Adobe Lightroom Classic** (v13.0+).

Standalone color-harmony tools help you plan cohesive palettes, but they leave you stuck with two tedious bottlenecks: **manually sampling dominant colors** one by one, and **recreating every shift by hand** inside your editor.

**ColorCode removes both.** With one menu click from Lightroom Classic's Develop module, it extracts your photo's perceptually dominant colors, ranks classic harmonies by minimal disruption, previews the grade live via WebGL2, and writes the approved shifts straight back to your RAW file's **Point Color** (`PointColors`) or **Color Mixer** sliders—with full non-destructive editability and single-step Undo.

![ColorCode running in Lightroom Classic Bridge mode with the RGB color wheel, harmony picker, and Apply to Lightroom controls](docs/screenshots/workspace.jpg)

## How It Works

1. In Lightroom Classic (**Develop** or **Library**), run **File → Plug-in Extras → ColorCode...**.
2. ColorCode opens as a lightweight overlay, extracts 3–6 dominant colors in **OKLab** space (ignoring neutral grays, crushed blacks, and blown highlights), and scores harmonies on an interactive color wheel.
3. Pick a harmony (or match a reference image), tune strength, skin-tone protection, and pinned swatches while previewing live in WebGL2.
4. Click **Apply to Lightroom**—shifts are written directly to `PointColors` or `Color Mixer` as a single History step (`Ctrl+Z` / `Cmd+Z` to undo), and the app closes cleanly with no background daemons.

No accounts, no cloud sync, no telemetry, and no destructive TIFF/PSD exports.

## Highlights

- **Perceptual Color Extraction** — Automated OKLab clustering with skin-tone protection, swatch pinning, custom hex picking, and Lightroom duplicate-merge detection.
- **Artistic Harmony Engine** — Ranks Triadic, Split-Complementary, Square, Complementary, Analogous, and Monochromatic schemes by smallest required hue shift, plus **Auto grade**, shift caps, and **Saved Looks**.
- **Reference Match** — Transfer palette feel and shadow/midtone/highlight tint balance from any reference image.
- **Live WebGL2 Preview** — Instant `Before` / `After` / `Split` comparison (hold `Space` to peek original, `R` to peek reference) on dark, mid-gray, or light backdrops.
- **Standalone Mode** — Works without Lightroom via drag-and-drop, `.XMP` preset export, and copyable bridge JSON.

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
