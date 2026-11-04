// Mock of the preload API (window.sg) so the renderer can be opened in a plain
// browser for screenshots / visual checks. Not shipped (only src/** is packaged).
(function () {
  const params = new URLSearchParams(location.search);
  const scenario = params.get('scenario') || 'home';
  const ok = (extra = {}) => Promise.resolve({ ok: true, ...extra });
  const listeners = {};
  const instances = [
    { id: 'i1', displayName: 'Crimson Zombies', description: 'Survive the nights in a Nether-tainted overworld. Event season 3, custom bosses and a shared economy.', mcVersion: '1.21.1', fabricVersion: '0.17.3', canPlay: true, playingNow: 14, discordUrl: 'https://discord.gg/x', changelog: 'New boss: the Warden of Ash.' },
    { id: 'i2', displayName: '100 Venecos Dijeron', description: 'Game show night.', mcVersion: '1.21.1', fabricVersion: '0.17.3', canPlay: true },
    { id: 'i3', displayName: 'BuildBattle', description: 'Plot build competition.', mcVersion: '1.21.1', fabricVersion: '0.16.14', canPlay: true },
    { id: 'i4', displayName: 'PaintBall', description: 'PVP minigame.', mcVersion: '1.21.1', fabricVersion: '0.17.3', canPlay: false }
  ];
  window.sg = {
    config: { apiBaseUrl: 'http://localhost', appVersion: '1.0.0', appName: 'SG-Client' },
    platform: 'win32',
    files: { pathFor: () => '' },
    system: { info: () => ok({ totalMemoryMb: 16384, freeMemoryMb: 8000, cpus: 8 }) },
    java: { status: () => ok({ installed: [{ component: 'java-runtime-delta', version: '21.0.7' }] }), pickExecutable: () => ok({ canceled: true }), test: () => ok() },
    window: { minimize() {}, maximize() {}, close() {}, onStateChange() {} },
    auth: {
      silentLogin: () => Promise.resolve(scenario === 'login' ? { ok: false } : { ok: true, profile: { name: 'Carlitos_sg', id: 'x' }, permissions: ['Admin'] }),
      startLogin: () => new Promise(() => {}), cancelLogin: ok, logout: ok, onBanned() {}
    },
    instances: {
      list: () => Promise.resolve(instances), get: (id) => Promise.resolve(instances.find((i) => i.id === id)),
      create: ok, update: ok, remove: ok, clone: ok, openFolder() {}, pickImage: () => Promise.resolve(null),
      play: () => ok(), stop: ok, running: () => ok({ running: scenario === 'playing' ? [{ id: 'i1', startedAt: Date.now() - 754000 }] : [], launching: [] }),
      playtime: () => ok({ totalMs: 37 * 3600000 + 12 * 60000, sessions: 40, runningSince: scenario === 'playing' ? Date.now() - 754000 : null }),
      openLog: ok, openCrashLog: ok, estimateSize: ok, repair: ok, stats: ok, copyLibrariesFrom: ok,
      onLaunchProgress: (cb) => { listeners.progress = cb; }
    },
    shell: { openExternal() {} },
    meta: { mcVersions: () => ok({ versions: ['1.21.1'] }), fabricVersions: () => ok({ versions: ['0.17.3'] }) },
    permissions: { list: () => ok({ permissions: [] }), create: ok, remove: ok },
    bans: { list: () => ok({ bans: [] }), create: ok, remove: ok },
    instancePermissions: { list: () => ok({ permissions: [] }), create: ok, remove: ok },
    configFiles: { list: () => ok({ files: [] }) },
    launcherStats: () => ok({ stats: { users: { knownTotal: 120, admins: 2 }, activity: { playingRightNow: 14 } } }),
    auditLog: { list: () => ok({ entries: [] }) },
    whitelist: { list: () => ok({ entries: [] }) },
    libraries: { list: () => ok({ libraries: [] }) },
    settings: {
      get: () => ok({ settings: { minMemoryMb: 1024, maxMemoryMb: 6144, jvmArgs: '', javaMode: 'auto', javaPath: '', gameWidth: 0, gameHeight: 0, fullscreen: false, onLaunch: 'minimize', reduceMotion: false } }),
      save: (s) => ok({ settings: s, rejectedJvmArgs: [] })
    },
    account: { getProfile: () => ok({ name: 'Carlitos_sg', skin: null, capes: [] }), wardrobe: { list: () => ok({ skins: [] }) } },
    updater: { install() {}, onInstalling() {} },
    app: { openLogs() {}, openGameFolder() {}, clearCache: ok }
  };
  window.__mockProgress = (d) => listeners.progress && listeners.progress(d);
})();
