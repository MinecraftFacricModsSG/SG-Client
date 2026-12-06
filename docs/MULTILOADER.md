# SG-Client 1.2.2 — multiloader
Deploy backend 0.3.1 before creating Forge/NeoForge instances. The API uses loader and loaderVersion and still accepts fabricVersion for legacy instances. Forge and NeoForge support targets Minecraft 1.20.1+ and 1.20.2+ respectively, in the 1.x release series. Older Forge installer formats and Minecraft 26.x are not supported by this initial integration.

Official installer JARs are downloaded from the loader Maven repositories and SHA-1 verified. The installer's client processors run with managed Java in the shared SG-Client game directory, not the official Minecraft directory. The generated profile is merged with the Mojang profile, and Forge/NeoForge mods are materialized with hash filenames under mods/ only during launch/play. Fabric retains .active-mods. Cache encryption, signed downloads and access controls are retained.

Before release: run npm ci, npm run check, npm test; test Microsoft login with the affected account; create Fabric, Forge and NeoForge 1.21.1 instances; launch each with a compatible mod; verify clean exit, second launch, and encrypted cache; verify Modrinth search/import/export. Test Windows/macOS/Linux before publishing.

The backend endpoint currently uses HTTP, not HTTPS; configure an HTTPS reverse proxy and then update API_BASE_URL before relying on encrypted transport. Do not log or share account tokens.
