# SG-Client 2.0 — automatic migration design
Status: development preview, not a production launcher. The existing Electron release workflow and main branch remain unchanged. The preview uses a separate application identifier and never writes the existing session, settings or Minecraft directories.

## Automatic transition (Windows first)
1. Ship a tested Electron bridge using the existing updater feed (latest.yml / NSIS). It must still be a fully functional launcher and remain usable if native migration fails.
2. Build native release with the same product identity, user-level install scope and explicit migration logic. Verify signed update manifests and artifacts against a pinned public key; use HTTPS. Keep the native feed separate until the migration is complete.
3. Export Electron safeStorage sessions directly to OS-protected storage via a one-time migration while the old application can decrypt them. Never export tokens to plaintext, a renderer, logs or arguments. Use DPAPI/Keychain/Secret Service as appropriate and test account migration; if storage is unavailable require reauthentication rather than exposing credentials.
4. Preserve location.json, settings, game/ and instances/ (including custom paths), local worlds and encryption keys. Do not run both engines against the same data directory. Close games first. Verify successful native startup, login, launch and rollback before removing obsolete Electron files or installer registration. Do not assume a stock Tauri NSIS package can safely overwrite Electron's installation.
5. The bridge downloads the verified native installer and launches a tested per-user silent migration. Retain the old executable until native startup is confirmed; on failure reopen Electron. Existing users receive this through their normal update channel, not a manual download. Users whose old launcher cannot start may still need manual recovery.
6. Configure the Tauri signed updater for subsequent releases. Keep private signing keys in CI secrets, not source. Test signed Windows installer, Mac architecture-specific bundle replacement and Linux AppImage separately. Do not publish native assets as the stable Electron release until all platforms and upgrade paths are validated.

## Ports required before release
- Microsoft OAuth PKCE / Xbox / XSTS / Minecraft, backend auth, per-account refresh, bans and permissions.
- Account migration and multi-instance process lifecycle, shared files, storage cleanup.
- Mojang metadata, Java, assets, libraries, Forge/NeoForge processors, Fabric, encrypted mod cache, signed downloads, hashes, Modrinth and mrpack.
- All existing renderer IPC contracts (see src/preload/preload.js), settings, skin management, Discord presence, diagnostics, reports, updater and admin operations.
- Reuse renderer HTML/CSS/JS after replacing the Electron bridge with typed Tauri commands. Do not simulate unavailable operations as successful.
- Platform installer upgrade and rollback tests; compare actual installed size, startup, RAM and launch behavior on identical hardware.

## Preview
Install Rust stable MSVC and Visual Studio C++ build tools on Windows, plus WebView2 if absent. From repository root:
```powershell
npx --yes --package @tauri-apps/cli@2 tauri icon assets/icon.png
cargo test --manifest-path src-tauri/Cargo.toml
npx --yes --package @tauri-apps/cli@2 tauri dev
npx --yes --package @tauri-apps/cli@2 tauri build --no-bundle
```
The preview has native HTTPS health checks and read-only legacy data detection, and an isolated interface. No native updater or release publishing is enabled. CI builds a Windows executable artifact for developer testing only.
