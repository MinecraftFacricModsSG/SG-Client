# SG-Client 2.0.4 — remaining release gates

This supplement is applied **after** the original 2.0.4 patch, not to the previous release. It intentionally leaves the public release block in place.

## Automated checks added

- Nine synthetic integration scenarios exercise the actual Electron bridge module with mocked network/child processes, disposable files and ephemeral signing keys. They check offline, bad signature, vault failure, interrupted transfer, bad installer checksum, installer failure, wrong installed binary, failed handoff and a successful handoff. They do not prove that a real Electron UI remains usable or that Windows NSIS relaunches.
- Rust platform mapping, Java selection, runtime key, native-library extensions and classpath separator are factored by Windows x64, macOS Intel, macOS ARM and Linux x64. OS-specific Minecraft rules remain conservative. The non-Windows game launch gate is deliberately retained: Unix runtime executable permissions, safe symlinks, vault and HWID still need implementation and testing.
- The existing macOS/Linux workflow now runs unit tests, not only cargo check; the signed Windows workflow also runs the recovery suite.

## Before publishing

| Check | Evidence required |
|---|---|
| Native update 2.0.3 -> 2.0.4 | Real signed update from the existing application, with no terminal, version confirmed after automatic relaunch. 2.0.3 has a hard-coded public feed; do not alter it just to test all users. Use an isolated test environment/feed or coordinate a controlled native-channel update. |
| Electron 1.2.4 -> final bridge -> native | Disposable Windows VM, original installer, test account, existing world, desktop shortcut. Exercise the updater through a controlled test feed; record actual results. |
| Recovery | Same VM with download interruption, corrupt payload, failed installer, failed login and restart. Confirm Electron remains usable; original world and settings remain present. |
| macOS Intel / ARM and Linux | Secure vault, preserved Electron HWID, game launch, signed update, real migration and recovery on each OS. Existing candidate bundles are unsigned for native updates and not ready for users. |
| Release | Successful checks for one commit, verified signed artifacts, platform-specific metadata and manually approved real test evidence. Keep public release v1.2.4 intact until all required platforms are ready. |

Do not generate placeholder approval evidence or remove the unconditional public gate from release.yml. No private keys, account tokens or real vaults belong in test artifacts or logs.

See `native-2.0.4-multiplatform.md` for the consolidated candidate and its remaining release gates.
