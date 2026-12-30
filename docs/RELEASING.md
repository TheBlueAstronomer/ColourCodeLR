# Releasing & Code Signing

Every pull request merged into `main` triggers [`.github/workflows/release.yaml`](../.github/workflows/release.yaml), which:

1. Runs TypeScript typechecking, Vitest engine tests, and Rust unit tests.
2. Packages `ColorCode.lrplugin.zip`.
3. Builds the Tauri v2 desktop installers for **Windows** (`.msi` / `.exe`) and **macOS** (`.dmg`).
4. Generates **SHA-256 checksums** for every file.
5. Signs **build provenance attestations via Sigstore** (`actions/attest-build-provenance`).
6. Publishes a new GitHub Release (`v<version>-build.<run_number>`).

## Verifying Releases (Sigstore)

Users can verify any downloaded release artifact came from this repository's official workflow:

```bash
gh attestation verify ColorCode.lrplugin.zip --repo TheBlueAstronomer/ColourCodeLR
```

## Enabling OS Code Signing (Windows & macOS)

Sigstore attestations work automatically with zero secrets. To also eliminate **Windows SmartScreen** and **macOS Gatekeeper** warnings, add the following repository secrets under **Settings → Secrets and variables → Actions**:

### macOS (Developer ID + Notarization)

Requires an active Apple Developer Program membership.

| Secret | Description |
| :--- | :--- |
| `APPLE_CERTIFICATE` | Base64-encoded `.p12` Developer ID Application certificate |
| `APPLE_CERTIFICATE_PASSWORD` | Password for the `.p12` file |
| `APPLE_SIGNING_IDENTITY` | e.g. `Developer ID Application: Your Name (TEAMID)` |
| `APPLE_ID` | Apple ID email for notarization |
| `APPLE_PASSWORD` | App-specific password for notarization |
| `APPLE_TEAM_ID` | 10-character Apple Developer Team ID |

### Windows (Authenticode)

Requires a Windows Code Signing certificate (commercial `.pfx`, or free open-source signing via [SignPath Foundation](https://signpath.org/)).

| Secret | Description |
| :--- | :--- |
| `WINDOWS_CERTIFICATE` | Base64-encoded `.pfx` code-signing certificate |
| `WINDOWS_CERTIFICATE_PASSWORD` | Password for the `.pfx` file |

### Tauri Updater Signing (Optional)

If you enable Tauri's built-in auto-updater later, add:

| Secret | Description |
| :--- | :--- |
| `TAURI_SIGNING_PRIVATE_KEY` | Generated with `npx tauri signer generate` |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Password for the private key |

Once those secrets are added, the release workflow detects and activates OS code signing automatically on the next merge to `main`.
