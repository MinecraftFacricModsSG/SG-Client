# SG-Client 2.0.0 — Windows distribution
Native package 2.0.0; final Electron bridge 1.3.1. Windows x64 only. macOS and Linux stay on the previous client. No public release has been created.

## Keys (generate once on owner's PC, outside repository)
PowerShell:
    $dir = Join-Path $HOME 'SG-Client-Signing'
    New-Item -ItemType Directory -Force $dir
    npx --yes --package @tauri-apps/cli@2 tauri signer generate -w "$dir\tauri.key"
    node -e "const c=require('crypto'),f=require('fs'),p=require('path');const d=process.argv[1];const k=c.generateKeyPairSync('ed25519');f.writeFileSync(p.join(d,'bridge-private.pem'),k.privateKey.export({type:'pkcs8',format:'pem'}),{flag:'wx'});f.writeFileSync(p.join(d,'bridge-public.pem'),k.publicKey.export({type:'spki',format:'pem'}),{flag:'wx'});" "$dir"
Keep secure backups; never commit or share private keys in chat.
Settings → Secrets and variables → Actions:
Secrets: TAURI_SIGNING_PRIVATE_KEY (tauri.key content), TAURI_SIGNING_PRIVATE_KEY_PASSWORD, SG_BRIDGE_PRIVATE_KEY (bridge-private.pem).
Variables: SG_NATIVE_UPDATER_PUBLIC_KEY (tauri.key.pub), SG_BRIDGE_PUBLIC_KEY (bridge-public.pem).
Tauri updater signing is not Authenticode; SmartScreen may warn.

## Build
After configuring all five Actions settings, push a new commit to dev/rust-tauri (the workflow also accepts manual dispatch when available). The signed workflow runs only when the two public variables exist. To trigger without editing source, use git commit --allow-empty -m "Build signed Windows distribution" followed by git push origin dev/rust-tauri. Download both artifacts. Test fresh Windows login, migration from 1.3.0, signed update, failure recovery, account/settings/world/cache preservation. The current production feed is fixed; a staging feed/build is still needed for end-to-end private migration testing. Check installer path and installed executable SHA-256. Do not use unsigned CI installer as a production migration candidate.

## Publication after validation
Publish native-v2.0.0 with installer and sig, not marked latest. Update native-stable with both manifests only after verifying URLs, hashes and signatures. Publish final Windows Electron v1.3.1 installer, latest.yml and blockmap last. Check auto-updater discovery and keep macOS/Linux metadata intact. Do not push v* tags from this branch: the existing legacy workflow publishes automatically.
Future native releases update both manifests together. Keep signing keys.

## Recovery and data
Bridge verifies signed metadata, installer and installed exe hash, exports DPAPI vault and waits for startup acknowledgment. Old installation and data remain as fallback. Start old launcher with --skip-native-bridge if needed. Settings imported with validation; encrypted cache reused if authentic; worlds and known user directories copied with SHA-256 verification on first launch, never removed from legacy. Not all third-party directories are migrated. Preview developer data remains separate; debug uses preview data. Installed builds use SG-Client-Native. Refresh tokens may expire; reauthentication may be necessary. Actual end-to-end migration and signed updates have not yet been verified.
