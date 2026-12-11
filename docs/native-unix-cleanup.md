# Native 2.0.4 — Unix legacy cleanup candidate

The signed Electron bridge records only the current packaged Electron 1.x app after a verified native handoff. Rust requires a signed release, an ordinary launch (no handoff nonce), authenticated active account, no active native game, a matching migration completion record, the expected native installation, and an eligible old app. The source must be user-owned, non-symlinked, match the recorded device/inode and executable SHA-256, and be in a known personal location. No elevated commands or system-package uninstallation are performed.

## Lifecycle

1. First ordinary authenticated native startup: if the old bridge/process is closed, rename the old app into a private sibling rollback directory. Install a symlink to the native `.app` at the old Mac path, or a small executable redirect at the old Linux AppImage path. The Linux native desktop entry created by the bridge is retained. If the redirect cannot be installed, restore the original path when unoccupied. Never overwrite unexpected files.
2. On another authenticated native process, verify the redirect and original installation identity again. Remove the retired app, then only fixed updater caches and Electron `Cache`, `Code Cache`, `GPUCache` under the original SG-Client profile. The native vault, original session, worlds, instances, settings, Preview and other profiles remain untouched. Write the completion marker only after successful cleanup. No new dependency or workflow is needed.
3. If any check fails, log the deferred condition. The first-stage rollback copy remains available until the next eligible start. A changed or partially removed backup is deliberately not force-deleted.

## Supported scope and exclusions

- macOS Intel/ARM: `~/Applications/SG-Client.app`, `~/Downloads/SG-Client.app`, `~/Desktop/SG-Client.app` with the original Electron bundle identifier. `/Applications`, DMG mounts, system or shared installs are preserved. No direct Dock preference editing; Finder aliases or already-pinned Dock items may require repinning if the OS follows the moved bundle rather than the original path. Validate this in real macOS tests.
- Linux x64: exact `SG-Client.AppImage` or `SG-Client-1.x.y.AppImage` in the home directory or directly under `~/Applications`, `~/Downloads`, `~/Desktop`, `~/.local/bin`. Package-manager installs, arbitrary/custom directories, foreign-owned, symlinked, or mounted sources are preserved. The redirect launches the native AppImage path without forwarding old migration arguments. Desktop entries pointing to the original path remain usable; unrelated entries are not rewritten.
- Cache paths outside the user's home, symlinked caches or unsafe trees are not removed. Cleanup can be deferred if a PID is reused or process discovery is inconclusive. No process is killed.

## Acceptance tests (before public rollout)

Use disposable test accounts/VMs and the isolated 1.2.4 update feed. On each macOS architecture and Linux: install the original release, create an account and world, migrate, start native from a regular shortcut, verify the rollback path and redirect, close and reopen normally, verify the old app and expected caches disappear and account/world survive. Verify the old shortcut, Finder/Dock and desktop entry. Simulate bad identity, symlink, busy process, read-only parent, conflicting redirect, and system-managed installation. Check `electron-cleanup.log`, `unix-electron-retired.json`, `electron-cleanup-complete.json`. Confirm no unexpected paths are changed. Windows regression: 2.0.3 → 2.0.4 and clean 1.2.4 → bridge → 2.0.4.

The JS tests run on the existing workflow; Unix Rust tests run in the existing platform jobs. These are not substitutes for the real interactive acceptance tests. Do not activate public feeds based solely on a successful build.
