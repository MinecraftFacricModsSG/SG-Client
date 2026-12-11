# Rust alpha.2 — Windows development test
Not a release. Keep Electron installed. Close both launchers before importing. In the Rust worktree, run:
```powershell
npm ci
node node_modules/electron/cli.js scripts/native-migration-export.js
npx --yes --package @tauri-apps/cli@2 tauri dev
```
The one-time import uses the existing Electron safeStorage implementation to read only SG-Client's own sessions, passes refresh tokens through stdin to Windows DPAPI CurrentUser, and writes an isolated protected vault. It also retains the original hardware ID; it never invents a replacement ID or bypasses bans. The file is not overwritten on repeated import. Close Electron completely first. The old launcher is not deleted. A previously rotated refresh token may require signing in again in the native preview. New accounts can be added after this preparation.
Rust implements OAuth PKCE (loopback with state and timeout), Xbox, XSTS, Minecraft profile, backend session, native account store, account switching, instance listing, manifest summaries and an isolated encrypted managed-file prefetcher (two parallel downloads, SHA1 verification, AES-GCM compatibility, optional reuse of valid encrypted Electron blobs). Preview limitations: only signed direct API paths; no CDN-only links or files larger than 128 MiB. The prefetcher never modifies the original instance directories. Tokens are not exposed through Tauri commands. The Minecraft process launcher, Java and Mojang game download/install pipeline, admin mutations, session watcher, signed updater and silent installation bridge are not yet implemented. No production publishing is enabled.
