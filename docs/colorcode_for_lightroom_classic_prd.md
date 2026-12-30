# Product Requirements Document: ColorCode for Lightroom Classic

| Field | Details |
| :--- | :--- |
| **Product Name** | ColorCode (working title) |
| **Version** | 1.1 (MVP + UI/UX Standards) |
| **Primary Platform** | Windows 10/11 (macOS compatibility preserved via Tauri v2) |
| **Target Host App** | Adobe Lightroom Classic (LrC) |
| **Core Stack** | Tauri v2 (Rust), React + TypeScript + Vite, Tailwind CSS, WebGL2, Motion (Framer Motion), Lua 5.1 SDK |
| **Integration Mode** | One-shot CLI + temporary file exchange (Phase 1); persistent tray app (Phase 2) |

---

## 1. Executive Summary & Problem Statement

Existing standalone color-harmony tools (such as Louimagin's Color Lab) help photographers design cohesive color grades, but they introduce two major workflow bottlenecks:

1. **Manual color sampling:** Users must visually identify and eyedropper dominant colors one by one.
2. **Manual transfer:** Users must leave the tool and recreate the suggested shifts by hand inside their photo editor.

**ColorCode** solves both problems as a lightweight, non-destructive companion utility for **Adobe Lightroom Classic**. With a single menu action inside the Develop module, ColorCode automatically extracts the photo's perceptually dominant colors, suggests realistic color-harmony adjustments ranked by minimal disruption, previews the result live, and writes the approved shifts directly back to the RAW file's **Point Color** sliders with native Undo support.

### Goals (MVP)
* **One-click round-trip** from Lightroom Classic's Develop module and back, leaving no background daemons running.
* **Automated, perceptually accurate extraction** of 3–6 dominant colors (ignoring neutral grays, crushed blacks, and blown highlights).
* **Artistic harmony suggestions** mapped on an RYB-adjusted wheel and ranked by smallest required shift.
* **Realistic guardrails** (swatch pinning, toggleable skin-tone protection, shift caps, and a global strength slider).
* **Non-destructive application** to Lightroom Classic's `PointColors` Develop settings, preserving full RAW editability and native `Ctrl+Z` / `Cmd+Z` undo.
* **High-craft, color-neutral UI** following strict motion, typography, visual depth, and UX psychology rules tailored for a darkroom editing environment.
* **Standalone dev/fallback mode** so the app can run without Lightroom (drag-and-drop an image, export a `.xmp` preset or inspect JSON output).

### Non-Goals (MVP)
* Support for cloud-based Adobe Lightroom (no plugin SDK).
* Destructive pixel exports (TIFF/PSD "Edit In..." round-trips) or baked 3D LUT (`.cube`) generation.
* Real-time live slider syncing inside Lightroom while dragging (deferred to Phase 2).
* Batch grading of multiple selected photos at once (MVP targets the single active photo).
* Cloud sync, user accounts, telemetry, or external API dependencies.

---

## 2. System Architecture

ColorCode uses a **three-part, local-only architecture**: a thin Lightroom Classic Lua plugin, a minimal Tauri v2 Rust shell, and a React/TypeScript frontend housing the color engine and live preview.

### End-to-End Round-Trip Flow (Phase 1: One-Shot CLI)
1. The user selects a photo in Lightroom Classic (Develop or Library module) and triggers **File -> Plug-in Extras -> ColorCode**.
2. `RunColorCode.lua` starts an async task, reads the active photo, and runs `LrExportSession` to export a temporary **sRGB JPEG** (max edge `1280px`) to the OS temp directory.
3. Lua invokes the compiled `colorcode.exe` via `LrTasks.execute`, passing `--input "<jpeg_path>"` and `--output "<json_path>"` (blocking the async task, *not* the LrC UI thread).
4. Tauri parses the CLI flags, opens a compact `alwaysOnTop` window over Lightroom, and serves the input JPEG to WebView2 via Tauri's `assetProtocol`.
5. The frontend runs OKLab clustering and RYB harmony scoring inside a **Web Worker**, displaying the extracted swatches, ranked harmonies, interactive color wheel, and live WebGL2 preview.
6. The user selects a harmony, optionally pins swatches or adjusts strength/toggles, and clicks **Apply** (or **Cancel**).
7. On **Apply**, the frontend calls the Rust IPC command `finish_session`, which writes `cc_out.json` to `--output` and exits with code `0`, returning keyboard focus to Lightroom.
8. `LrTasks.execute` returns. Lua checks for `cc_out.json`, decodes it with `rxi/json.lua`, and if `applied == true`, calls `photo:applyDevelopSettings(...)` inside `catalog:withWriteAccessDo(...)`.
9. Lua deletes both temporary files (`cc_in_*.jpg` and `cc_out_*.json`).

---

## 3. Repository Structure

Keep the Tauri app and the Lightroom plugin in a single monorepo so the bridge contract stays synchronized.

```text
colorcode-lrc/
├── package.json
├── vite.config.ts
├── tsconfig.json
├── src/                              # React + TypeScript frontend
│   ├── main.tsx
│   ├── App.tsx
│   ├── types/
│   │   └── contract.ts               # Shared IPC, bridge JSON, and engine types
│   ├── engine/                       # Pure TypeScript (no DOM dependencies)
│   │   ├── worker.ts                 # Web Worker entrypoint
│   │   ├── colorSpace.ts             # sRGB <-> Linear RGB <-> OKLab <-> OKLCh
│   │   ├── rybWheel.ts               # Standard hue <-> artistic RYB hue mapping
│   │   ├── extractor.ts              # Neutral filtering + weighted K-means++
│   │   ├── harmonies.ts              # Templates + 0-359 deg min-effort solver
│   │   ├── guardrails.ts             # Pinning, skin-tone protection, shift caps
│   │   └── pointColorSerializer.ts   # Swatch shifts -> LrC PointColors strings
│   ├── renderer/
│   │   └── previewShader.ts          # WebGL2 fragment shader for live preview
│   └── components/
│       ├── PreviewCanvas.tsx         # Live image + before/after hold/split
│       ├── ColorWheel.tsx            # Interactive SVG/Canvas RYB wheel
│       ├── SwatchList.tsx            # Extracted swatches with pin/mute controls
│       ├── HarmonyPicker.tsx         # Ranked harmony cards
│       ├── RollingNumber.tsx         # Tabular animated numeric readout
│       └── ActionBar.tsx             # Strength, skin-tone, apply mode, Apply/Cancel
├── src-tauri/                        # Tauri v2 Rust shell
│   ├── Cargo.toml
│   ├── tauri.conf.json               # Window config, assetProtocol, CSP
│   ├── capabilities/
│   │   └── default.json              # Permissions for core + asset scope
│   └── src/
│       ├── main.rs
│       └── lib.rs                    # CLI parsing, managed state, IPC commands
├── ColorCode.lrplugin/               # Lightroom Classic Lua 5.1 plugin
│   ├── Info.lua                      # Plugin manifest & LrExportMenuItems
│   ├── PluginInfoProvider.lua        # Plug-in Manager UI (set .exe path, debug log)
│   ├── RunColorCode.lua              # Main round-trip orchestrator
│   ├── InspectPointColors.lua        # Phase 0 diagnostic utility (optional menu item)
│   └── json.lua                      # Bundled rxi/json.lua (Lua 5.1 compatible)
└── tests/
    └── engine/                       # Vitest unit tests for math, clustering, harmonies
```

---

## 4. Phase 0: Technical Spike (Mandatory Prerequisite)

Adobe does not formally document the exact internal string layout of `PointColors` returned by `photo:getDevelopSettings()` in the Lightroom Classic Lua SDK (it is a Lua array of comma-separated numeric strings, typically ~19 values per swatch representing source H/S/L, shift H/S/L, range, and falloff ramps).

**Before implementing `pointColorSerializer.ts`:**
1. Add one manual **Point Color** swatch to a test photo in the target installation of Lightroom Classic, with distinct, recognizable values (e.g., Hue Shift `+20`, Sat Shift `-10`, Lum Shift `+5`, Range `50`).
2. Run a one-off diagnostic script (`InspectPointColors.lua`) that logs the exact Lua table:
   ```lua
   local LrLogger = import 'LrLogger'
   local LrApplication = import 'LrApplication'
   local LrDialogs = import 'LrDialogs'

   local logger = LrLogger('ColorCodeInspect')
   logger:enable('logfile')

   local photo = LrApplication.activeCatalog():getTargetPhoto()
   local settings = photo:getDevelopSettings()
   local pc = settings.PointColors

   if pc then
       for i, v in ipairs(pc) do
           logger:info(string.format("[%d] = %s", i, tostring(v)))
       end
       LrDialogs.message("PointColors logged", "Count: " .. #pc)
   else
       LrDialogs.message("PointColors", "nil / empty")
   end
   ```
3. Document the exact index-to-parameter mapping and value ranges (e.g., normalized `0..1` vs degrees `0..360`) in `src/engine/POINT_COLOR_SPEC.md`, and verify by applying a synthetic string back via `photo:applyDevelopSettings({ PointColors = { ... } })`.

---

## 5. Core Functional Requirements

### 5.1 Lightroom Classic Plugin (`ColorCode.lrplugin`)
* **FR-LR-01 (Menu Registration):** Register the command under `LrExportMenuItems` (not `LrLibraryMenuItems`) in `Info.lua` so it appears in **File -> Plug-in Extras** and remains accessible while working in the **Develop** module.
* **FR-LR-02 (Executable Path Config):** Provide a Plug-in Manager section (`PluginInfoProvider.lua`) storing the path to `colorcode.exe` (via `LrPrefs.prefsForPlugin()`), with a file-picker browse button. If unset or missing when triggered, prompt the user cleanly to configure it.
* **FR-LR-03 (Async Execution):** Wrap the entire workflow in `LrTasks.startAsyncTask` so the Lightroom UI stays responsive while exporting and waiting.
* **FR-LR-04 (Temp Preview Export):** Use `LrExportSession` with:
  * `LR_format = "JPEG"`
  * `LR_jpeg_quality = 0.90`
  * `LR_export_colorSpace = "sRGB"` (critical for matching WebView2 rendering)
  * `LR_size_doConstrain = true`, `LR_size_resizeType = "longEdge"`, `LR_size_maxWidth = 1280`, `LR_size_maxHeight = 1280`
  * Unique temp filenames (e.g., timestamp + photo local ID) inside `LrPathUtils.getStandardFilePath("temp")`.
* **FR-LR-05 (Windows Quoting):** When invoking `LrTasks.execute` on Windows, wrap the *entire* command in an outer pair of double quotes to prevent `cmd.exe` from stripping inner quotes when paths contain spaces:
  ```lua
  local cmd = '""' .. exePath .. '" --input "' .. inPath .. '" --output "' .. outPath .. '""'
  ```
* **FR-LR-06 (Apply Modes & Undo):** Read `cc_out.json` using `rxi/json.lua`. If `applied == true`:
  * If `applyMode == "append"`, read `photo:getDevelopSettings().PointColors or {}` and append the returned `pointColors` entries.
  * If `applyMode == "replace"`, overwrite `PointColors` with the returned entries.
  * Apply inside `catalog:withWriteAccessDo("Apply ColorCode Grade", ...)` so it creates a single History step and supports native Undo.
* **FR-LR-07 (Cleanup):** Always delete the temp input JPEG and temp output JSON in a cleanup block (whether the user applied, canceled, or closed the app).

### 5.2 Tauri v2 Desktop Shell (`src-tauri/`)
* **FR-TA-01 (CLI Parsing):** Parse optional `--input <path>` and `--output <path>` flags at startup and store them in managed `tauri::State`.
* **FR-TA-02 (Standalone Mode):** If `--input` or `--output` is omitted, launch in **standalone mode** (no error), allowing the user to drag-and-drop a local image and copy/download the resulting JSON or `.xmp` preset.
* **FR-TA-03 (Window Behavior):** Configure `tauri.conf.json` with:
  * Default size $1100 \times 720$ (minimum $880 \times 580$), centered on launch.
  * `alwaysOnTop: true` (when launched in Lightroom bridge mode) so it floats cleanly above the Develop module.
  * Dark background color (`#1e1e1e`) to prevent white flash on startup.
* **FR-TA-04 (Local File Loading):** Enable `app.security.assetProtocol` with scope permitting `$TEMP/**` and configure CSP `img-src` to allow `asset: http://asset.localhost` (and `blob: data:` for standalone mode) so the frontend can load the input JPEG using `convertFileSrc()`.
* **FR-TA-05 (IPC Commands):** Expose:
  * `get_session_args() -> SessionArgs`
  * `finish_session(payload: String) -> Result<(), String>` (writes `payload` UTF-8 to `outputPath`, then calls `app.exit(0)`).
  * `cancel_session()` (optionally writes `{"applied":false}` or skips writing, then calls `app.exit(0)`).
* **FR-TA-06 (Window Close):** Closing the window via the OS `X` button or pressing `Escape` exits cleanly with code `0` without writing `applied: true`.

### 5.3 Color Extraction & Harmony Engine (`src/engine/`)
All math modules must be **pure TypeScript** with zero DOM/React dependencies so they run inside a Web Worker and can be unit-tested in Node via Vitest.

* **FR-EN-01 (Downscaling & Filtering):** Downscale the input image to a max edge of `256px` before clustering. Convert pixels from sRGB to Linear RGB to **OKLab** / **OKLCh**. Exclude pixels that fall outside configurable thresholds:
  * Low chroma: $C < 0.03$ (near-neutrals/grays).
  * Extreme lightness: $L < 0.12$ (crushed blacks) or $L > 0.94$ (blown highlights).
* **FR-EN-02 (Weighted Clustering):** Run deterministic (seeded) **weighted K-means++** in OKLab space with $k = 5$ by default (user-adjustable 3–6). Weight each pixel by its chroma ($w = C^\alpha$, default $\alpha = 1.0$) so vivid accent colors are not drowned out by large muted surfaces. Return clusters sorted by $\text{areaFraction} \times \text{meanChroma}$ descending.
* **FR-EN-03 (RYB Wheel Mapping):** Implement a smooth, monotonic piecewise-linear (or cubic) mapping between standard perceptual/HSL hue ($0^\circ$–$360^\circ$) and an **artistic RYB wheel** (e.g., Red $0^\circ$, Orange $60^\circ$, Yellow $120^\circ$, Green $180^\circ$, Blue $240^\circ$, Purple $300^\circ$) so orange opposes blue/teal and red opposes green. Provide both `toRybHue()` and `fromRybHue()`.
* **FR-EN-04 (Harmony Templates):** Support five core harmonies defined by anchor offsets in RYB degrees:
  * `complementary`: `[0, 180]`
  * `split_complementary`: `[0, 150, 210]`
  * `analogous`: `[0, 30, 330]`
  * `triadic`: `[0, 120, 240]`
  * `square`: `[0, 90, 180, 270]`
* **FR-EN-05 (Minimum-Effort Rotation Solver):**
  * For each harmony template, sweep base rotation $\theta$ from $0^\circ$ to $359^\circ$ in $1^\circ$ steps.
  * For each unlocked, active cluster, find the nearest anchor angle in the rotated template and compute the signed shortest angular delta $\Delta$.
  * Score $\theta$ by $\sum \text{cluster.weight} \times |\Delta|$. Pick the $\theta$ minimizing the score.
  * Rank the 5 harmonies ascending by their minimum total weighted shift.
* **FR-EN-06 (Guardrails):**
  * **Pinning:** When a user pins one or more swatches, the solver constrains $\theta$ so the pinned swatch's hue aligns with an anchor ($\Delta = 0^\circ$). If multiple swatches are pinned, pin the primary one and keep all pinned swatches at $\Delta = 0^\circ$.
  * **Skin-Tone Protection (default: ON):** Flag clusters whose standard hue falls in the $15^\circ$–$50^\circ$ range with moderate chroma/lightness. When enabled, clamp their hue shift to $\pm 3^\circ$ (or $0^\circ$).
  * **Shift Cap:** Clamp raw recommended hue shifts to $\pm 25^\circ$ (in standard hue degrees) so suggestions remain photographic.
  * **Global Strength Slider (0%–100%, default 75%):** Scale all final hue/saturation/luminance deltas linearly by $\text{strength} / 100$.
* **FR-EN-07 (Point Color Serialization):** Convert each active, shifted swatch into a Lightroom Classic `PointColors` string conforming to the Phase 0 `POINT_COLOR_SPEC.md`. Skip swatches whose effective shift is `0` across H, S, and L.

### 5.4 Frontend UI & Live Preview (`src/`)
* **FR-UI-01 (Color-Neutral Chrome):** Use strictly neutral dark grays (`#181818`, `#1e1e1e`, `#262626`, `#333333`) and desaturated text (`#e5e5e5`, `#a3a3a3`) for all UI chrome. Avoid saturated brand accents near the image canvas to prevent simultaneous-contrast perception bias.
* **FR-UI-02 (Layout):** Two-pane workspace:
  * **Left (~65% width):** Live preview canvas with aspect-fit scaling and a **Before / After** toggle (hold `Space` to peek at original, plus a button toggle).
  * **Right (~35% width):** Scrollable control panel containing:
    1. Interactive **RYB Color Wheel** showing extracted cluster dots (sized by weight) and harmony anchor lines/arrows pointing from original hue to target hue.
    2. **Extracted Swatches** list (3–6 items) showing before/after color split, delta readout (e.g., `+8°`), **Pin** toggle, **Mute/Ignore** toggle, and a subtle badge if flagged as a skin tone.
    3. **Harmony Picker** listing the 5 harmonies ranked by lowest shift, showing the harmony name, mini anchor dots, and a relative shift indicator (e.g., "Subtle", "Moderate", "Strong").
    4. **Controls & Footer:** Global Strength slider (0–100%), Skin-Tone Protection toggle, Apply Mode (`Append` / `Replace`), **Cancel** button, and **Apply to Lightroom** button (or **Export JSON / XMP** in standalone mode).
* **FR-UI-03 (Live Preview Shader):** Render the image in a WebGL2 `<canvas>` with a fragment shader that approximates Lightroom's Point Color shifts in real time (smooth Gaussian/cosine falloff around each swatch's source hue/saturation/luminance in OKLCh/HSL). Target 60 FPS while dragging the Strength slider.
* **FR-UI-04 (Keyboard Shortcuts):**
  * `Space` (hold): Show original image.
  * `Enter`: Apply to Lightroom (when focused in window, not on a text input).
  * `Escape`: Cancel and close.

---

## 6. UI/UX, Motion & Craft Standards

All frontend implementation (Agent 4) must adhere to the **`userinterface-wiki`** skill by Raphael Salaja (`https://github.com/raphaelsalaja/userinterface-wiki`) and the core motion, micro-interaction, and UX principles defined below.

> **Agent Skill Installation:** Coding agents supporting skills.sh can load the full rule files directly via:
> ```bash
> npx skills add raphaelsalaja/userinterface-wiki --skill userinterface-wiki
> ```

### 6.1 ColorCode-Specific Application Map & Guardrails
Because ColorCode is a precision darkroom utility used repeatedly during editing sessions, **restraint and speed override decorative flair**:

| ColorCode Component | Rules to Apply | Explicit Restraint / Override |
| :--- | :--- | :--- |
| **WebGL2 Preview & Before/After (`Space`)** | `none-high-frequency`, `ux-doherty-under-400ms`, `staging-one-focal-point` | **Zero cross-fade** when holding `Space` or scrubbing Strength; colorists must judge exact pixel deltas instantaneously. |
| **Strength Slider Scrubbing** | `spring-for-gestures` (on thumb release), `ux-fitts-hit-area`, `type-tabular-nums-for-data`, **Rolling numbers** | Track update is 1:1 with pointer (no laggy easing during drag). |
| **RYB Color Wheel Arrows & Dots** | **Moving in arcs**, `spring-for-interruptible`, `physics-spring-for-overshoot`, **Staging the focus** | When switching harmonies, dots and anchor lines sweep along circular arcs around the wheel—never cut straight across the center. |
| **Extracted Swatch List** | **Staggering** (`< 50ms` per item), `mode-pop-layout-for-lists`, `ux-millers-chunking` (3–6 items), **Rolling numbers** on $\Delta$ readouts | Use `tabular-nums` so digits never jitter horizontally when toggling harmonies or scrubbing Strength. |
| **Initial Extraction Load** | **Skeleton screens**, **Labour illusion** (subtle "Analyzing OKLab palette..." text if $> 120\text{ms}$), `ux-doherty-perceived-speed` | Never show a generic spinning circle for the swatch list or wheel. |
| **Pin / Mute / Skin-Tone Toggles** | `physics-active-state` (`scale(0.95)`–`0.98`), `pseudo-hit-target-expansion` (min 32px), `morphing-spring-rotation` | Keep duration in `120–180ms`. |
| **Harmony Picker Cards** | **Shared element transition** (sliding active pill/border indicator), **Von Restorff effect** (distinct highlight on active + `#1 Best Match`), `ux-hicks-minimize-choices` (5 cards max), **Scroll snap** (if horizontally scrolled on narrow widths) | Use neutral luminance contrast (not saturated colors) to avoid biasing color judgment. |
| **Tooltips & Popovers** | **Origin awareness** (scale from trigger/cursor anchor), `timing-no-entrance-context-menu` (context menus appear instantly, exit only) | Never animate out from viewport center. |
| **Apply to Lightroom Button** | **Morph** (button smoothly morphs into compact spinner/checkmark state on click), **Peak-end rule** (brief, crisp confirmation before exit), `visual-button-shadow-anatomy`, **Exaggerated feedback** (subtle confirmation pulse) | Keep total exit confirmation under `250ms` so focus drops back into Lightroom immediately. |
| **Standalone Drop Zone** | **Anticipation wind-up** / **Squash & stretch** (`0.95–1.05`) on drag-over, `ux-postels-accept-messy-input` (accept JPG/PNG/WebP/TIFF gracefully) | — |
| **Audio Feedback (Optional)** | Off by default in MVP; if added in a future phase, strictly follow Categories 5 & 6 below (confirmation-only, toggleable, respects `prefers-reduced-motion`). | — |

### 6.2 Core Motion, Micro-Interaction & UX Principles
Every rule below must be honored across the interface (deduplicated from the project's design specification):

#### Disney's 12 Principles Adapted for UI
* **Squash & stretch:** Let things flatten on contact and stretch in motion to show they have mass (keep deformation subtle in the `0.95–1.05` range).
* **Anticipation wind-up:** Pull back slightly (a small wind-up/charge-up) before a big action so it doesn't come out of nowhere.
* **Staging the focus:** One thing gets the spotlight at a time; dim or quiet competing elements.
* **Pose to pose:** Define explicit start and end states and let the browser/motion engine interpolate the frames in between.
* **Follow through:** When the main element stops, its secondary parts settle a moment later.
* **Slow in & slow out:** Accelerate and decelerate naturally; nothing real moves at a single constant speed (reserve linear easing for progress indicators).
* **Moving in arcs:** Travel on a curve instead of a straight line (especially critical for hues and nodes on the RYB color wheel).
* **Secondary action:** Pair a main move with a small supporting flourish that reinforces—never distracts from—it.
* **Snappy timing:** Timing decides how it feels; user-initiated UI motion must stay under `300ms`.
* **Exaggerated feedback (Exaggeration):** Overdo key feedback moments slightly so people actually notice the state change.
* **Solid drawing in 3D:** Give 2D elements believable depth using consistent light-source shadows, layering, and elevation.
* **Overall appeal:** The polish achieved when every micro-detail (radius, alignment, spacing, typography, transition) is cared for.

#### Micro-Interactions & Tactile Physics
* **Rolling numbers:** Roll changing digits smoothly (e.g., swatch degree deltas, Strength percentage) with `tabular-nums`.
* **Staggering:** Stagger list/panel entries sequentially (keep delay under `50ms` per item).
* **Shared element transition:** Animate shared elements smoothly from one state/view into the next (e.g., active harmony indicator, selected swatch highlight).
* **Origin awareness:** Things grow out of where the mouse is clicked or finger is tapped, not from an arbitrary center point.
* **Morph:** The button itself becomes the loading spinner or confirmation icon rather than swapping abruptly or spawning a detached loader.
* **Scroll snap:** A flicked carousel or scrollable card strip must always lock onto a whole card.
* **Rubber banding:** Pulling past the end of a scroll area or bounded range stretches and springs back cleanly.
* **Interruptible motion:** Let users change their mind mid-animation (e.g., rapidly clicking between harmonies or cancelling a button press) using spring physics that preserve velocity.
* **Fling:** A quick flick gesture should dismiss/close a dismissible panel or sheet, even if it barely moved in distance.

#### Laws of UX & Cognitive Psychology
* **Fitts's law:** The bigger and nearer the target, the quicker people hit it.
* **Bigger hit areas:** Make the clickable/tappable zone larger than the visible button (using invisible padding or negative-inset pseudo-elements, minimum `32px`).
* **Hick's law:** Extra choices slow people down; minimize visible options and use progressive disclosure.
* **Miller's law:** Working memory holds about 7 items ($7 \pm 2$); break swatches, controls, and metadata into scannable chunks.
* **Doherty threshold:** If a response takes over `400ms`, it feels slow; keep feedback instant.
* **Postel's law:** Accept input however people give it, and return it clean.
* **Jakob's law:** People expect your app to work the way other apps (especially Lightroom) already do.
* **Frequency of use:** Controls people use constantly (e.g., Before/After toggle, slider scrubbing, keyboard navigation) should barely animate—or not animate at all.
* **Labour illusion:** Show the work while people wait when an operation isn't instantaneous.
* **Skeleton screens:** Show the layout's shape/wireframe while loading, not a generic spinning circle.
* **Von Restorff effect:** The element that looks different is more salient and remembered.
* **Change blindness:** A quiet change in the corner often goes unseen; bridge cause and effect visually (e.g., animated indicator, origin-aware transition, or morphing button).
* **Peak-end rule:** People remember the best part of an experience and the ending; finish every Apply action with a crisp, unmistakable confirmation state.

---

### 6.3 Complete `userinterface-wiki` Rulebook (152 Rules / 12 Categories)

Reference rule IDs below during code generation and automated PR/agent reviews.

| Priority | Category | Impact | Prefixes |
| :---: | :--- | :---: | :--- |
| 1 | Animation Principles | **CRITICAL** | `timing-`, `physics-`, `staging-` |
| 2 | Timing Functions | **HIGH** | `spring-`, `easing-`, `duration-`, `none-` |
| 3 | Exit Animations | **HIGH** | `exit-`, `presence-`, `mode-`, `nested-` |
| 4 | CSS Pseudo Elements | MEDIUM | `pseudo-`, `transition-`, `native-` |
| 5 | Audio Feedback | MEDIUM | `a11y-`, `appropriate-`, `impl-`, `weight-` |
| 6 | Sound Synthesis | MEDIUM | `context-`, `envelope-`, `design-`, `param-` |
| 7 | Morphing Icons | LOW | `morphing-` |
| 8 | Container Animation | MEDIUM | `container-` |
| 9 | Laws of UX | **HIGH** | `ux-` |
| 10 | Predictive Prefetching | MEDIUM | `prefetch-` |
| 11 | Typography | MEDIUM | `type-` |
| 12 | Visual Design | **HIGH** | `visual-` |

#### 1. Animation Principles (CRITICAL)
* `timing-under-300ms` — User animations must complete within `300ms`.
* `timing-consistent` — Similar elements use identical timing values.
* `timing-no-entrance-context-menu` — Context menus: no entrance animation, exit only.
* `easing-natural-decay` — Use exponential ramps for natural decay, not linear.
* `easing-no-linear-motion` — Linear easing only for progress indicators.
* `physics-active-state` — Interactive elements need `:active` scale transform.
* `physics-subtle-deformation` — Squash/stretch in `0.95–1.05` range.
* `physics-spring-for-overshoot` — Springs for overshoot-and-settle, not easing.
* `physics-no-excessive-stagger` — Stagger delays under `50ms` per item.
* `staging-one-focal-point` — One prominent animation at a time.
* `staging-dim-background` — Dim modal/dialog backgrounds.
* `staging-z-index-hierarchy` — Animated elements respect z-index layers.

#### 2. Timing Functions (HIGH)
* `spring-for-gestures` — Gesture-driven motion (drag, flick) must use springs.
* `spring-for-interruptible` — Interruptible motion must use springs.
* `spring-preserves-velocity` — Springs preserve input energy on release.
* `spring-params-balanced` — Avoid excessive oscillation in spring params.
* `easing-for-state-change` — System state changes use easing curves.
* `easing-entrance-ease-out` — Entrances use `ease-out`.
* `easing-exit-ease-in` — Exits use `ease-in`.
* `easing-transition-ease-in-out` — View transitions use `ease-in-out`.
* `easing-linear-only-progress` — Linear only for progress/time representation.
* `duration-press-hover` — Press/hover: `120–180ms`.
* `duration-small-state` — Small state changes: `180–260ms`.
* `duration-max-300ms` — User-initiated max `300ms`.
* `duration-shorten-before-curve` — Fix slow feel with shorter duration, not curve.
* `none-high-frequency` — No animation for high-frequency interactions.
* `none-keyboard-navigation` — Keyboard navigation instant, no animation.
* `none-context-menu-entrance` — Context menus: no entrance, exit only.

#### 3. Exit Animations (HIGH)
* `exit-requires-wrapper` — Conditional motion elements need `AnimatePresence` wrapper.
* `exit-prop-required` — Elements in `AnimatePresence` need `exit` prop.
* `exit-key-required` — Dynamic lists need unique keys, not array index.
* `exit-matches-initial` — Exit mirrors initial for symmetry.
* `presence-hook-in-child` — `useIsPresent` in child, not parent.
* `presence-safe-to-remove` — Call `safeToRemove` after async cleanup.
* `presence-disable-interactions` — Disable interactions on exiting elements.
* `mode-wait-doubles-duration` — Mode `"wait"` doubles duration; halve timing.
* `mode-sync-layout-conflict` — Mode `"sync"` causes layout conflicts.
* `mode-pop-layout-for-lists` — Use `popLayout` for list reordering.
* `nested-propagate-required` — Nested `AnimatePresence` needs `propagate` prop.
* `nested-consistent-timing` — Coordinate parent-child exit durations.

#### 4. CSS Pseudo Elements (MEDIUM)
* `pseudo-content-required` — `::before`/`::after` need `content` property.
* `pseudo-over-dom-node` — Pseudo-elements over extra DOM nodes for decoration.
* `pseudo-position-relative-parent` — Parent needs `position: relative`.
* `pseudo-z-index-layering` — Z-index for correct pseudo-element layering.
* `pseudo-hit-target-expansion` — Negative inset for larger hit targets.
* `pseudo-marker-styling` — Use `::marker` for custom list bullet styles.
* `pseudo-first-line-styling` — Use `::first-line` for typographic treatments.
* `transition-name-required` — View transitions need `view-transition-name`.
* `transition-name-unique` — Each transition name unique during transition.
* `transition-name-cleanup` — Remove transition name after completion.
* `transition-over-js-library` — Prefer View Transitions API over JS libraries.
* `transition-style-pseudo-elements` — Style `::view-transition-group` for custom animations.
* `native-backdrop-styling` — Use `::backdrop` for dialog backgrounds.
* `native-placeholder-styling` — Use `::placeholder` for input styling.
* `native-selection-styling` — Use `::selection` for text selection styling.

#### 5. Audio Feedback (MEDIUM) *(Optional / Post-MVP)*
* `a11y-visual-equivalent` — Every sound must have a visual equivalent.
* `a11y-toggle-setting` — Provide toggle to disable sounds.
* `a11y-reduced-motion-check` — Respect `prefers-reduced-motion` for sound.
* `a11y-volume-control` — Allow independent volume adjustment.
* `appropriate-no-high-frequency` — No sound on typing or keyboard nav.
* `appropriate-confirmations-only` — Sound for confirmations/submissions only.
* `appropriate-errors-warnings` — Sound for errors that can't be overlooked.
* `appropriate-no-decorative` — No sound on hover or decorative moments.
* `appropriate-no-punishing` — Inform, don't punish with harsh sounds.
* `impl-preload-audio` — Preload audio files to avoid delay.
* `impl-default-subtle` — Default volume subtle (`0.3`), not loud.
* `impl-reset-current-time` — Reset `currentTime` before replay.
* `weight-match-action` — Sound weight matches action importance.
* `weight-duration-matches-action` — Sound duration matches action duration.

#### 6. Sound Synthesis (MEDIUM) *(Optional / Post-MVP)*
* `context-reuse-single` — Reuse single `AudioContext`, don't create per sound.
* `context-resume-suspended` — Resume suspended `AudioContext` before playing.
* `context-cleanup-nodes` — Disconnect audio nodes after playback.
* `envelope-exponential-decay` — Exponential ramps for natural decay.
* `envelope-no-zero-target` — Exponential ramps target `0.001`, not `0`.
* `envelope-set-initial-value` — Set initial value before ramping.
* `design-noise-for-percussion` — Filtered noise for clicks/taps.
* `design-oscillator-for-tonal` — Oscillators with pitch sweep for tonal sounds.
* `design-filter-for-character` — Bandpass filter to shape percussive sounds.
* `param-click-duration` — Click sounds: `5–15ms` duration.
* `param-filter-frequency-range` — Click filter: `3000–6000Hz`.
* `param-reasonable-gain` — Gain under `1.0` to prevent clipping.
* `param-q-value-range` — Filter Q: `2–5` for focused but natural tone.

#### 7. Morphing Icons (LOW)
* `morphing-three-lines` — Every icon uses exactly 3 SVG lines.
* `morphing-use-collapsed` — Unused lines use collapsed constant.
* `morphing-consistent-viewbox` — All icons share same `viewBox` (`14x14`).
* `morphing-group-variants` — Rotational variants share group and base lines.
* `morphing-spring-rotation` — Spring physics for grouped icon rotation.
* `morphing-reduced-motion` — Respect `prefers-reduced-motion`.
* `morphing-jump-non-grouped` — Instant rotation jump between non-grouped icons.
* `morphing-strokelinecap-round` — Round stroke line caps.
* `morphing-aria-hidden` — Icon SVGs are `aria-hidden`.

#### 8. Container Animation (MEDIUM)
* `container-two-div-pattern` — Outer animated div, inner measured div; never same element.
* `container-guard-initial-zero` — Guard `bounds === 0` on initial render, fall back to `"auto"`.
* `container-use-resize-observer` — Use `ResizeObserver` for measurement, not `getBoundingClientRect`.
* `container-overflow-hidden` — Set `overflow: hidden` on animated container during transitions.
* `container-no-excessive-use` — Use sparingly: buttons, accordions, interactive elements.
* `container-callback-ref` — Use callback ref (not `useRef`) for measurement hooks.
* `container-transition-delay` — Add small delay for natural catching-up feel.

#### 9. Laws of UX (HIGH)
* `ux-fitts-target-size` — Size interactive targets for easy clicking (min `32px`).
* `ux-fitts-hit-area` — Expand hit areas with invisible padding or pseudo-elements.
* `ux-hicks-minimize-choices` — Minimize choices to reduce decision time.
* `ux-millers-chunking` — Chunk data into groups of 5–9 for scannability.
* `ux-doherty-under-400ms` — Respond within `400ms` to feel instant.
* `ux-doherty-perceived-speed` — Fake speed with skeletons, optimistic UI, progress indicators.
* `ux-postels-accept-messy-input` — Accept messy input, output clean data.
* `ux-progressive-disclosure` — Show what matters now, reveal complexity later.
* `ux-jakobs-familiar-patterns` — Use familiar UI patterns users know from other tools.
* `ux-aesthetic-usability` — Visual polish increases perceived usability.
* `ux-proximity-grouping` — Group related elements spatially with tighter spacing.
* `ux-similarity-consistency` — Similar elements should look alike.
* `ux-common-region-boundaries` — Use boundaries to group related content.
* `ux-von-restorff-emphasis` — Make important elements visually distinct.
* `ux-serial-position` — Place key items first or last in sequences.
* `ux-peak-end-finish-strong` — End experiences with clear success states.
* `ux-teslers-complexity` — Move complexity to the system, not the user.
* `ux-goal-gradient-progress` — Show progress toward completion.
* `ux-zeigarnik-show-incomplete` — Show incomplete state to drive completion.
* `ux-pragnanz-simplify` — Simplify complex visuals into clear forms.
* `ux-pareto-prioritize-features` — Prioritize the critical 20% of features.
* `ux-cognitive-load-reduce` — Minimize extraneous cognitive load.
* `ux-uniform-connectedness` — Visually connect related elements with lines or frames.

#### 10. Predictive Prefetching (MEDIUM)
* `prefetch-trajectory-over-hover` — Trajectory prediction over hover; reclaims `100–200ms`.
* `prefetch-not-everything` — Prefetch by intent, not viewport; avoid wasted bandwidth.
* `prefetch-hit-slop` — Use `hitSlop` to trigger predictions earlier.
* `prefetch-touch-fallback` — Fall back gracefully on touch devices (no cursor).
* `prefetch-keyboard-tab` — Prefetch on keyboard navigation when focus approaches.
* `prefetch-use-selectively` — Use predictive prefetching where latency is noticeable.

#### 11. Typography (MEDIUM)
* `type-tabular-nums-for-data` — Tabular numbers for columns, dashboards, readouts.
* `type-oldstyle-nums-for-prose` — Oldstyle numbers blend into body text.
* `type-slashed-zero` — Slashed zero in code-adjacent UIs.
* `type-opentype-contextual-alternates` — Keep `calt` enabled for contextual glyph adjustment.
* `type-disambiguation-stylistic-set` — Enable `ss02` to distinguish `I/l/1` and `0/O`.
* `type-optical-sizing-auto` — Leave `font-optical-sizing: auto` for size-adaptive glyphs.
* `type-antialiased-on-retina` — Antialiased font smoothing on retina displays.
* `type-text-wrap-balance-headings` — `text-wrap: balance` on headings for even lines.
* `type-underline-offset` — Offset underlines below descenders.
* `type-no-font-synthesis` — Disable `font-synthesis` to prevent faux bold/italic.
* `type-font-display-swap` — Use `font-display: swap` to avoid invisible text during load.
* `type-variable-weight-continuous` — Use continuous weight values (`100–900`) with variable fonts.
* `type-text-wrap-pretty` — `text-wrap: pretty` for body text to reduce orphans.
* `type-justify-with-hyphens` — Pair `text-align: justify` with `hyphens: auto`.
* `type-letter-spacing-uppercase` — Add letter-spacing to uppercase and small-caps text.
* `type-proper-fractions` — Use `diagonal-fractions` for proper typographic fractions.

#### 12. Visual Design (HIGH)
* `visual-concentric-radius` — Inner radius = outer radius minus padding for nested elements.
* `visual-layered-shadows` — Layer multiple shadows for realistic depth.
* `visual-shadow-direction` — All shadows share same offset direction (single light source).
* `visual-no-pure-black-shadow` — Use neutral colors, not pure black, for shadows.
* `visual-shadow-matches-elevation` — Shadow size indicates elevation in consistent scale.
* `visual-animate-shadow-pseudo` — Animate shadow via pseudo-element opacity for performance.
* `visual-consistent-spacing-scale` — Use a consistent spacing scale, not arbitrary values.
* `visual-border-alpha-colors` — Semi-transparent borders adapt to any background.
* `visual-button-shadow-anatomy` — Six-layer shadow anatomy for polished buttons.

---

## 7. Interface Contracts & Data Schemas

### 7.1 Bridge Return File (`cc_out.json`)
Written by Tauri to `--output`, read by `RunColorCode.lua`.

```json
{
  "version": 1,
  "applied": true,
  "applyMode": "append",
  "harmony": "complementary",
  "strength": 0.75,
  "pointColors": [
    "0.083, 0.450, 0.520, 0.045, 0.000, 0.000, 0.000, 0.000, 0.500, 0.000, 0.000, 0.000, 1.000, 0.000, 0.000, 0.000, 1.000, 0.000, 0.000"
  ]
}
```
*(Exact numeric format of each `pointColors` string is finalized in Phase 0.)*

### 7.2 Shared TypeScript Types (`src/types/contract.ts`)
```ts
export type HarmonyType =
  | "complementary"
  | "split_complementary"
  | "analogous"
  | "triadic"
  | "square";

export type ApplyMode = "append" | "replace";

export interface SessionArgs {
  mode: "lightroom" | "standalone";
  inputPath: string | null;
  outputPath: string | null;
}

export interface ExtractedSwatch {
  id: string;
  rgb: [number, number, number];       // 0-255 sRGB
  oklab: [number, number, number];     // L (0-1), a, b
  oklch: [number, number, number];     // L, C, h (0-360)
  stdHue: number;                      // 0-360 HSL hue
  rybHue: number;                      // 0-360 RYB hue
  areaFraction: number;                // 0-1 share of chromatic pixels
  weight: number;                      // normalized area * chroma
  isSkinTone: boolean;
  pinned: boolean;
  muted: boolean;
}

export interface SwatchShift {
  swatchId: string;
  targetRybHue: number;
  targetStdHue: number;
  deltaHueDeg: number;                 // signed, after guardrails (before strength)
  deltaSat: number;                    // optional, default 0 in MVP
  deltaLum: number;                    // optional, default 0 in MVP
}

export interface HarmonySuggestion {
  type: HarmonyType;
  baseRotationRyb: number;             // 0-359
  anchorRybHues: number[];
  score: number;                       // lower = smaller total shift
  shifts: SwatchShift[];
}

export interface BridgeOutputPayload {
  version: 1;
  applied: boolean;
  applyMode: ApplyMode;
  harmony: HarmonyType;
  strength: number;                    // 0-1
  pointColors: string[];
}
```

---

## 8. Non-Functional Requirements

* **NFR-01 (Cold Launch Speed):** Tauri window should open and render the input image in under `1.0s` on a typical Windows 11 desktop.
* **NFR-02 (Clustering Latency):** OKLab extraction and harmony solving on a `256px` buffer must complete in under `150ms` inside the Web Worker.
* **NFR-03 (Memory Footprint):** Keep total Tauri + WebView2 memory usage under `120 MB` during active use (Lightroom Classic is memory-intensive).
* **NFR-04 (Preview Responsiveness):** Dragging the Strength slider must update the WebGL2 canvas at 60 FPS with zero main-thread jank.
* **NFR-05 (Color Space Consistency):** Preview exports are strictly **sRGB**. Note in a subtle UI tooltip that the in-app preview is a close approximation; final rendering uses Lightroom's native ProPhoto RGB Point Color engine.
* **NFR-06 (Deterministic Results):** Seed the K-means++ initializer (e.g., mulberry32 with a fixed seed) so opening the same photo twice always yields the same extracted swatches.
* **NFR-07 (Reduced Motion):** Respect the OS `prefers-reduced-motion` media query globally across all transitions, springs, and morphing icons.

---

## 9. Edge Cases & Error Handling

| Scenario | Expected Behavior |
| :--- | :--- |
| **No photo selected in LrC** | Lua shows a brief `LrDialogs.message` ("Select a photo first.") and exits cleanly. |
| **Video file or offline/missing RAW** | Lua detects export failure, displays the error message, cleans up any partial temp files, and exits. |
| **Spaces or Unicode in Windows paths** | Lua double-quotes the `LrTasks.execute` command; Rust reads raw `OsString`/`PathBuf` args safely. |
| **Monochrome / near-gray photo** | If fewer than 1% of pixels pass the chroma filter, show a clear inline message ("Too little color detected to compute a harmony") and disable Apply. |
| **All swatches pinned or muted** | Compute harmony normally for visualization, show "No active swatches to shift", and disable Apply. |
| **User closes window with `X` or `Esc`** | Exit cleanly with code `0`; Lua sees no `applied: true`, skips catalog write, and deletes temp files. |
| **App crashes / non-zero exit** | Lua catches missing/invalid `cc_out.json`, logs details via `LrLogger`, shows a concise error dialog, and cleans up temp files. |
| **`colorcode.exe` not configured / moved** | Lua prompts the user with instructions to set the path in *File -> Plug-in Manager -> ColorCode*. |
| **Existing `PointColors` exceed LrC limit** | Default to `append`; if `applyDevelopSettings` silently caps or fails, provide `replace` mode as a fallback. |
| **WebGL2 unavailable** | Gracefully fall back to a 2D Canvas displaying the original image with a subtle note that live preview is unavailable (swatches and Apply still work). |

---

## 10. Suggested Agent Team Breakdown

The codebase is cleanly partitioned so four coding agents can work in parallel once **Phase 0** and `src/types/contract.ts` are locked:

| Agent / Workstream | Owned Paths | Primary Deliverables |
| :--- | :--- | :--- |
| **Agent 1: Engine** | `src/engine/`, `tests/engine/` | `colorSpace.ts`, `rybWheel.ts`, `extractor.ts`, `harmonies.ts`, `guardrails.ts`, `pointColorSerializer.ts`, Web Worker, and Vitest suite. |
| **Agent 2: Tauri / Rust** | `src-tauri/` | Tauri v2 scaffold, CLI arg parsing, `assetProtocol` + CSP config, `get_session_args` / `finish_session` / `cancel_session` IPC commands, window config. |
| **Agent 3: Lightroom Plugin** | `ColorCode.lrplugin/` | `Info.lua`, `PluginInfoProvider.lua`, `RunColorCode.lua`, `InspectPointColors.lua`, bundled `rxi/json.lua`, sRGB export, Windows quoting, cleanup. |
| **Agent 4: UI & Renderer** | `src/components/`, `src/renderer/`, `src/App.tsx` | Color-neutral Tailwind layout, WebGL2 preview shader, interactive RYB wheel, swatch list, harmony picker, `RollingNumber`, standalone drag-and-drop mode, keyboard shortcuts, and full compliance with **Section 6** (`userinterface-wiki` + motion/UX rules). |

---

## 11. Phased Delivery Plan & Acceptance Criteria

### Phase 0: Spike & Contract Lock
* Run `InspectPointColors.lua` in Lightroom Classic and document `POINT_COLOR_SPEC.md`.
* Commit `src/types/contract.ts` and sample `cc_out.json` fixtures.
* **Done when:** A hardcoded `PointColors` string can be applied to a test photo via Lua and visibly moves a Point Color swatch in Lightroom's Develop panel.

### Phase 1A: Round-Trip Skeleton
* Scaffold Tauri v2 + React + Vite app and `ColorCode.lrplugin`.
* Hardcode a dummy JSON response in Tauri's Apply button.
* **Done when:** Triggering *File -> Plug-in Extras -> ColorCode* in LrC exports an sRGB JPEG, opens the Tauri window showing that image, applies the dummy swatch on click, closes the window, deletes temp files, and supports `Ctrl+Z` undo.

### Phase 1B: Color Engine & Live Preview
* Implement OKLab extraction, RYB mapping, harmony solver, guardrails, and `pointColorSerializer.ts` with full unit test coverage.
* Build the UI components, interactive RYB wheel, and WebGL2 preview shader following Section 6 standards.
* **Done when:** In standalone mode, dropping a photo extracts 3–6 accurate swatches in under `150ms`, ranks harmonies logically, responds to pinning/skin-tone/strength at 60 FPS, and outputs valid `cc_out.json` strings.

### Phase 1C: Integration & Polish
* Connect the real engine to the Tauri IPC commands and test end-to-end across 10+ diverse photos (portraits, landscapes, street, low-key, monochrome).
* Audit the frontend against Section 6 (`userinterface-wiki` rules + `prefers-reduced-motion`).
* Verify `append` vs `replace` modes, paths with spaces, and standalone `.xmp` preset download.
* **Done when:** All edge cases in Section 9 pass without leaving orphaned temp files or crashing Lightroom.

### Phase 2: Future Enhancements (Out of Scope for MVP)
* **Persistent Tray Mode:** Keep Tauri minimized in the Windows system tray listening on `localhost` for instant launch and live slider updates in Lightroom while dragging.
* **Batch Grading:** Select multiple photos in LrC and apply the derived grade across the set.
* **Custom Harmony / Reference Image:** Drop a movie still or reference photo to match its extracted palette.
* **Color Grading (3-Way Wheels) Support:** Optionally emit subtle Shadow/Midtone/Highlight split-toning alongside `PointColors`.
* **Optional Audio Feedback:** Subtle, toggleable Web Audio API confirmation cues following Section 6.3 Categories 5 & 6.

---

## 12. Verification & Testing Strategy

1. **Engine Unit Tests (Vitest):**
   * Round-trip accuracy of `sRGB -> OKLab -> sRGB` and `stdHue -> rybHue -> stdHue` (error $< 0.5^\circ$).
   * Neutral filtering strips pure grays/blacks/whites.
   * Synthetic two-color image (e.g., orange + teal) ranks `complementary` #1 with near-zero shift.
   * Pinning a swatch forces its `deltaHueDeg === 0`.
   * Skin-tone protection clamps shifts for swatches in the $15^\circ$–$50^\circ$ hue band.
   * Shift cap enforces $|\text{deltaHueDeg}| \le 25^\circ$.
2. **CLI / IPC Integration Test:**
   * Run the compiled `.exe` from PowerShell with a path containing spaces (`C:\Temp\my test folder\in.jpg` and `out.json`).
   * Verify `out.json` parses cleanly and contains valid `version`, `applied`, and `pointColors` fields.
3. **UI/UX & Motion Audit (Section 6):**
   * Run the `userinterface-wiki` skill audit on `src/components/` and verify zero CRITICAL violations.
   * Confirm `Space` (Before/After) and slider scrubbing have zero laggy easing.
   * Confirm wheel dots move in arcs and rapid harmony switching is interruptible.
   * Confirm all interactive targets meet the `32px` minimum hit area (including negative-inset pseudo-elements).
   * Confirm `tabular-nums` prevents horizontal layout jitter on `RollingNumber` readouts.
   * Confirm `prefers-reduced-motion: reduce` disables spring/morph motion cleanly.
4. **Manual Lightroom Classic E2E Checklist:**
   * Works from both **Library** and **Develop** modules.
   * Works on a RAW file, a JPEG, and a Virtual Copy.
   * `Ctrl+Z` reverts the entire grade in one step.
   * Cancel / `Esc` / `X` leaves the photo's History stack untouched.
   * Temp directory contains zero leftover `cc_in_*` or `cc_out_*` files after exit.