# Client release checklist (Windows x64)
## Confirmed by the user's runtime tests
- Vanilla, Fabric, Forge and NeoForge all reached Minecraft.
- Native UI, migrated account and authenticated backend access.
## Implemented but still needs real runtime verification
- Preparation button polish, running panel, context menu and 429 backoff.
- Modrinth search/install/update, supported .mrpack imports/exports, wardrobe, CSV whitelist import, configuration folder picker, storage, logs and Discord.
- Hardware identity parity check (Help & feedback). Compares against the existing migrated identity; does not expose or change it. The user confirmed parity on one Windows PC. A clean first login is now implemented, using the compatible hardware algorithm and normal backend authentication; an existing or unreadable vault is never replaced. Existing Electron or alternate native directories require migration.
## Release blockers
- Verify native hardware identity on multiple Windows machines and test independent first login in a clean Windows environment. One successful comparison does not establish universal parity.
- Verify native library folder ZIP upload (resource packs and shaders), complete drag/drop authorization, config folder updates and full pack compatibility; review banned-mod and integrity parity with original client.
- Confirm simultaneous games and account lifecycle, failure logs, runtime and migration from clean and existing installations.
- Provision Tauri signing keys and the separate Ed25519 Electron bridge key; build a stable signed installer and signed manifest in a test channel, verify fallback and existing saves/settings. Do not publish production tags from the alpha branch.
- Windows GPU selection is still controlled by Windows. LAN sharing and automatic crash uploads are disabled. macOS/Linux are not yet supported.
No backend modifications or public release were made.

The Windows preview CI now builds an NSIS installer as well as the native EXE. It is an isolated alpha, without release publishing or Electron as a runtime dependency. Existing Electron installation and update pipeline remain unchanged. The native installer requires WebView2; the bootstrapper handles it if absent. The preview installer is not the signed production migration bridge.

Support copy and ZIP system.txt now share a Markdown report with Windows edition/build, CPU model and core/thread counts, detected GPUs and driver versions, total/free memory, configured game memory/window, launcher window size and scaling, and last successfully started native instance with Java major and UTC timestamp. Hardware detection is best effort. GPU type and graphics API are not inferred from the model name; only an explicitly named Microsoft software renderer is marked software. No identifiers, credentials or personal paths are collected. Last-instance metadata is recorded on future launches; no retroactive guess.

The candidate now reports 2.0.0 and uses the SG-Client native executable. Debug builds keep the preview data directory; installed release builds use SG-Client-Native. The Electron bridge installs in its separate directory and only acknowledges startup after the active account is validated. Existing preview data is not silently merged into production. No production release has been published.