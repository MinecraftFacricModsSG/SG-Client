# Rust alpha.2 — Windows development test
Not a release. Keep Electron installed. Close both launchers before importing. In the Rust worktree, run:
```powershell
npm ci
node node_modules/electron/cli.js scripts/native-migration-export.js
npx --yes --package @tauri-apps/cli@2 tauri dev
```
The one-time import uses the existing Electron safeStorage implementation to read only SG-Client's own sessions, passes refresh tokens through stdin to Windows DPAPI CurrentUser, and writes an isolated protected vault. It also retains the original hardware ID; it never invents a replacement ID or bypasses bans. The file is not overwritten on repeated import. Close Electron completely first. The old launcher is not deleted. A previously rotated refresh token may require signing in again in the native preview. New accounts can be added after this preparation.
Rust implements OAuth PKCE (loopback with state and timeout), Xbox, XSTS, Minecraft profile, backend session, native account store, account switching, instance listing, manifest summaries and compatible AES-GCM/SHA1 cache primitives. Tokens are not exposed through Tauri commands. The Minecraft process launcher, game download/install pipeline, admin mutations, session watcher, signed updater and silent installation bridge are not yet implemented. No production publishing is enabled.
