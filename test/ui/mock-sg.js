// Mock of the preload API (window.sg) so the renderer can be opened in a plain
// browser for screenshots / visual checks. Not shipped (only src/** is packaged).
(function () {
  const params = new URLSearchParams(location.search);
  const scenario = params.get('scenario') || 'home';
  const ok = (extra = {}) => Promise.resolve({ ok: true, ...extra });
  const listeners = {};
  const instances = [
    { id: 'i1', serverAddress: 'mc.carlitossg.com', autoJoin: true, displayName: 'Crimson Zombies', description: 'Survive the nights in a Nether-tainted overworld. Event season 3, custom bosses and a shared economy.', mcVersion: '1.21.1', fabricVersion: '0.17.3', canPlay: true, playingNow: 14, discordUrl: 'https://discord.gg/x', changelog: 'New boss: the Warden of Ash.' },
    { id: 'i2', displayName: '100 Venecos Dijeron', description: 'Game show night.', mcVersion: '1.21.1', fabricVersion: '0.17.3', canPlay: true },
    { id: 'i3', displayName: 'BuildBattle', description: 'Plot build competition.', mcVersion: '1.21.1', fabricVersion: '0.16.14', canPlay: true },
    { id: 'i4', displayName: 'PaintBall', description: 'PVP minigame.', mcVersion: '1.21.1', fabricVersion: '0.17.3', canPlay: false }
  ];
  window.sg = {
    config: { apiBaseUrl: 'http://localhost', appVersion: '1.0.0', appName: 'SG-Client' },
    platform: 'win32',
    files: { pathFor: () => '' },
    system: {
      info: () => ok({ totalMemoryMb: 16384, freeMemoryMb: 8000, cpus: 8 }),
      gpu: () => ok({ report: { hybrid: true, worst: 'old', gpus: [
        { name: 'NVIDIA GeForce RTX 3060 Laptop GPU', vendor: 'nvidia', driverVersion: '31.0.15.2849', driverDate: '2023-01-24', driverAgeMonths: 21, vramMb: 6144, status: 'old', updateUrl: 'https://www.nvidia.com/Download/index.aspx' },
        { name: 'Intel(R) UHD Graphics', vendor: 'intel', driverVersion: '31.0.101.4502', driverDate: '2024-06-12', driverAgeMonths: 5, vramMb: 1024, status: 'ok', updateUrl: 'https://www.intel.com/content/www/us/en/support/detect.html' }
      ] } })
    },
    server: { ping: () => ok({ status: { online: true, ping: 38, version: '1.21.1', players: { online: 42, max: 200, sample: [] }, motd: 'SG Network · Temporada 3 · Crimson Zombies', favicon: null } }) },
    live: { status: () => ok({ live: scenario === 'nolive' ? { live: false, platforms: [] } : { live: true, platforms: [{ platform: 'twitch', channel: 'Carlitos_sg', url: 'https://twitch.tv/carlitos_sg', live: true, title: 'Evento Crimson Zombies con subs', viewers: 1834, game: 'Minecraft' }] } }) },
    modrinth: {
      search: () => ok({ total: 3, hits: [
        { projectId: 'P7dR8mSH', title: 'Fabric API', author: 'modmuss50', description: 'Lightweight and modular API providing common hooks and intercompatibility measures utilized by mods using the Fabric toolchain.', downloads: 98000000, categories: ['library'], icon: null },
        { projectId: 'AANobbMI', title: 'Sodium', author: 'jellysquid3', description: 'The fastest and most compatible rendering optimization mod for Minecraft.', downloads: 61000000, categories: ['optimization'], icon: null },
        { projectId: 'gvQqBUqZ', title: 'Lithium', author: 'jellysquid3', description: 'No-compromises game logic optimization mod.', downloads: 32000000, categories: ['optimization'], icon: null }
      ] }),
      install: () => ok({ installed: { name: 'Sodium', version: '0.6.0' }, deps: [] }),
      checkUpdates: () => ok({ updates: [] }),
      applyUpdate: ok
    },
    support: {test:()=>ok({results:[{name:'SG-Client API',ok:true,ms:72,status:200}]}),system:()=>ok({text:'SG-Client mock system'}),saveLogs:ok},
    reports: { sendBug: ok },
    screenshots: {
      list: () => ok({ items: Array.from({ length: 6 }, (_, i) => ({ name: `2026-11-0${i + 1}_20.15.0${i}.png`, takenAt: Date.now() - i * 86400000, size: 2400000, thumb: shotSvg(i) })) }),
      view: () => ok({ dataUrl: shotSvg(0) }), open: ok, openFolder: ok, copy: ok, remove: ok, share: ok
    },
    gallery: { list: () => ok({ items: [] }), remove: ok },
    storage: {
      usage: () => ok({ isDefaultLocation: true, usage: { reclaimable: { orphans: 2.2 * 1024 ** 3, logs: 85 * 1024 ** 2 }, total: 9.2 * 1024 ** 3, dataRoot: 'C:\\Users\\carlos\\AppData\\Roaming\\SG-Client', shared: { assets: 780 * 1024 ** 2, libraries: 210 * 1024 ** 2, versions: 96 * 1024 ** 2, java: 410 * 1024 ** 2, cache: 12 * 1024 ** 2 }, instances: [
        { id: 'i1', name: 'Crimson Zombies', orphan: false, saves: 640 * 1024 ** 2, total: 3.1 * 1024 ** 3 },
        { id: 'i2', name: '100 Venecos Dijeron', orphan: false, saves: 20 * 1024 ** 2, total: 1.4 * 1024 ** 3 },
        { id: 'ix', name: null, orphan: true, saves: 300 * 1024 ** 2, total: 2.2 * 1024 ** 3 }
      ] } }),
      clean: ok, location: () => ok({ dataRoot: '', isDefault: true }), move: ok, onMoveProgress() {}
    },
    lan: { status: () => ok({ status: { enabled: false, peers: [], receivedBytes: 0, servedBytes: 0 } }) },
    analytics: { get: () => ok({ analytics: mockAnalytics() }) },
    mrpack: { import: () => ok({ canceled: true }), export: () => ok({ canceled: true }), onProgress() {} },
    java: { status: () => ok({ installed: [{ component: 'java-runtime-delta', version: '21.0.7' }] }), pickExecutable: () => ok({ canceled: true }), test: () => ok() },
    window: { minimize() {}, maximize() {}, close() {}, onStateChange() {} },
    auth: {
      silentLogin: () => Promise.resolve(scenario === 'login' ? { ok: false } : { ok: true, profile: { name: 'Carlitos_sg', id: 'x' }, permissions: ['Admin'] }),
      startLogin: () => new Promise(() => {}), cancelLogin: ok, logout: ok, onBanned() {}, listAccounts:()=>ok({activeId:'x',accounts:[{id:'x',name:'Carlitos_sg'}]}), addAccount:()=>ok({profile:{id:'y',name:'OtherPlayer'}}), switchAccount:()=>ok(), removeAccount:ok
    },
    instances: {
      list: () => Promise.resolve(instances), get: (id) => Promise.resolve(instances.find((i) => i.id === id)),
      create: ok, update: ok, remove: ok, clone: ok, openFolder() {}, pickImage: () => Promise.resolve(null),
      play: () => ok(), stop: ok, running: () => ok({ running: scenario === 'playing' ? [{ id: 'i1', startedAt: Date.now() - 754000 }] : [], launching: [] }),
      playtime: () => ok({ totalMs: 37 * 3600000 + 12 * 60000, sessions: 40, runningSince: scenario === 'playing' ? Date.now() - 754000 : null }),
      openLog: ok, openCrashLog: ok, estimateSize: ok, repair: ok, stats: ok, copyLibrariesFrom: ok,
      pendingUpdate: () => ok({ count: 7, bytes: 48 * 1024 * 1024, total: 114 }),
      onLaunchProgress: (cb) => { listeners.progress = cb; }
    },
    shell: { openExternal() {} },
    meta: { mcVersions: () => ok({ versions: ['1.21.1'] }), fabricVersions: () => ok({ versions: ['0.17.3'] }), loaderVersions: (loader) => ok({versions: loader === 'forge' ? ['52.0.1'] : loader === 'neoforge' ? ['21.1.200'] : ['0.17.3']}) },
    permissions: { list: () => ok({ permissions: [] }), create: ok, remove: ok },
    bans: { list: () => ok({ bans: [] }), create: ok, remove: ok },
    instancePermissions: { list: () => ok({ permissions: [] }), create: ok, remove: ok },
    configFiles: { list: () => ok({ files: [] }) },
    launcherStats: () => ok({ stats: { users: { knownTotal: 120, admins: 2 }, activity: { playingRightNow: 14 } } }),
    auditLog: { list: () => ok({ entries: [] }) },
    whitelist: { list: () => ok({ entries: [] }) },
    libraries: { list: () => ok({ libraries: [] }) },
    settings: {
      get: () => ok({ settings: { minMemoryMb: 1024, maxMemoryMb: 6144, jvmArgs: '', javaMode: 'auto', javaPath: '', gameWidth: 0, gameHeight: 0, fullscreen: false, onLaunch: 'minimize', reduceMotion: false, language: params.get('lang') || 'en', downloadLimitMbps: 0, lanSharing: false, autoReportCrashes: true, dismissedGpuWarning: '' } }),
      save: (s) => ok({ settings: s, rejectedJvmArgs: [] })
    },
    account: { getProfile: () => ok({ name: 'Carlitos_sg', skin: null, capes: [] }), wardrobe: { list: () => ok({ skins: [] }) } },
    updater: { install() {}, onInstalling() {} },
    app: { openLogs() {}, openGameFolder() {}, clearCache: ok }
  };
  function shotSvg(i) {
    const hues = [265, 20, 160, 200, 330, 45];
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 160 90'><defs><linearGradient id='g' x2='0' y2='1'><stop offset='0' stop-color='hsl(${hues[i % 6]},60%,55%)'/><stop offset='1' stop-color='hsl(${hues[i % 6] + 30},40%,18%)'/></linearGradient></defs><rect width='160' height='90' fill='url(#g)'/><path d='M0 70 L30 52 L55 62 L90 40 L120 58 L160 45 L160 90 L0 90Z' fill='rgba(0,0,0,.45)'/></svg>`;
    return 'data:image/svg+xml,' + encodeURIComponent(svg);
  }
  function mockAnalytics() {
    const daily = Array.from({ length: 30 }, (_, i) => { const d = new Date(Date.now() - (29 - i) * 86400000); return { day: d.toISOString().slice(5, 10), players: Math.round(30 + 25 * Math.sin(i / 3) + (d.getDay() % 6 === 0 ? 30 : 0) + i) }; });
    const heatmap = Array.from({ length: 7 }, (_, d) => Array.from({ length: 24 }, (_, h) => Math.max(0, Math.round((h >= 17 && h <= 23 ? 400 : h >= 12 ? 160 : h < 2 ? 120 : 10) * (d === 0 || d === 6 ? 1.6 : 1) * (0.7 + ((d * 7 + h) % 5) / 10)))));
    return { totals: { players: 386, sessions: 4120, hours: 6930, avgSessionMin: 101, playingNow: 42 }, daily, heatmap, instances: [
      { name: 'Crimson Zombies', players: 312, sessions: 3010, hours: 5420, avgSessionMin: 108 },
      { name: '100 Venecos Dijeron', players: 140, sessions: 820, hours: 1100, avgSessionMin: 80 },
      { name: 'BuildBattle', players: 66, sessions: 290, hours: 410, avgSessionMin: 85 }
    ] };
  }
  window.__mockProgress = (d) => listeners.progress && listeners.progress(d);
})();
