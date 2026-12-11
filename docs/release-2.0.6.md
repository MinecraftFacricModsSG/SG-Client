# SG-Client 2.0.6 / Electron 1.3.4

2.0.5 has already been offered publicly on the native channel. Do not replace its signed binaries. Build 2.0.6 and keep 1.2.4 as the public Electron release until QA is complete.

Windows: first handoff waits for the matching nonce and migration record before scheduling the existing exit worker. The worker validates the marker again and retains all user data. Test a fresh 1.2.4 Sandbox migration, first normal close, shortcut reopening, and failure recovery. Unix cleanup retains its two-start rollback design.

macOS: original Electron builds used ad-hoc signing when CSC_LINK was absent. Native candidates use ad-hoc signing when APPLE_CERTIFICATE is absent. This is not Developer ID notarization. Both native architectures must pass strict codesign verification. A notarized build remains preferred. For ad-hoc distribution, test initial launch and actual update on both Mac architectures; configure production-release environment variable SG_MAC_ADHOC_APPROVED=2.0.6 only after explicitly accepting the limitation. Never disable Gatekeeper globally. The existing Electron macUpdater remains unchanged.

Build all via workflow dispatch platforms=all publish=false. Review artifacts, run Windows, Mac and Linux QA. For publication set SG_RELEASE_APPROVED=2.0.6 in production-release, configure required reviewers and RELEASES_REPO_TOKEN; dispatch all with publish=true only after review. The publication job re-verifies artifacts and requires the exact approval version. Do not publish incomplete candidates or overwrite existing signed version assets. A failed partial publication requires inspection before retry.
