# SG-Client 2.0.4 — candidate, not a production release

## Changes
- Renderer reads the actual Rust build version instead of a fixed string.
- Signed updater waits up to 60 seconds for the auth operation, reports progress, and logs check/install outcomes. On Windows the Tauri NSIS updater owns exit/relaunch; no second restart is requested.
- Electron bridge displays migration progress, sets a native working directory and repairs only known SG-Client shortcuts with empty arguments after a validated handoff.
- Existing DPAPI migration, signature/hash validation, and deferred cleanup are retained. Legacy data is not removed.
- macOS Intel/ARM and Linux installer *candidates* are built as artifacts only. No credentials/HWID migration or native updater activation on those systems: the current vault/hardware and Minecraft preparation implementations are Windows-only. Do not distribute those artifacts to users.
- Existing public Electron release workflow is deliberately blocked on this branch. New native-stage workflow only creates a draft, never updates native-stable or latest. Existing public 1.2.4 is unaffected.

## Required validation
1. Apply patch to commit 363f865, run Rust and Node tests, then push dev/rust-tauri. Check all workflows. The manual staging workflow may need to be present on the default branch before GitHub permits workflow_dispatch; the local staging script is the alternative.
2. Download the signed Windows candidate. Verify Ed25519, SHA-256 and metadata; install it on the existing native test PC, with Minecraft closed. Confirm the correct UI version and no leftover Electron. No public channel change needed for this manual test.
3. In a disposable Windows VM with a backup, install the original public v1.2.4, create a test account and world. Test the Electron bridge using a controlled updater feed (do not replace the global latest release to test). For a real online bridge test, a separate test feed with signed candidate URLs must be configured; not included here. Test online, offline, interrupted download, auth failure, repeated desktop launch, and a subsequent signed native-to-native update. Record actual results, not only unit tests.
4. Complete macOS/Linux secure credential storage, Minecraft/Java preparation and legacy HWID compatibility; test login, game launch, migration and signed updates on actual OSes. Preserve old Electron packages until then.
5. Only after the above is passed, implement/enable the final cross-platform publish stage, verify complete platform metadata, and release the final bridge to public latest. Do not use the current Windows-only bridge as a public multi-platform release.

The updater change cannot repair a race in a previously installed binary before that binary receives 2.0.4. If the existing updater skips the update, use the verified 2.0.4 installer on the test machine. No guarantee of automatic relaunch until observed in a real Windows update. The Windows-only native bridge still intentionally defers cleanup during --bridge-ready handoff and schedules it on a later normal launch.
