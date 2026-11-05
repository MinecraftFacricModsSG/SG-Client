// Información de la PC para Ajustes, reportes de crash y el aviso de drivers.
//
// GPU: en Windows se lee Win32_VideoController (nombre, versión y FECHA del
// driver) con PowerShell oculto; en otros sistemas, lo que da Chromium.
// Un driver de gráficos viejo (sobre todo Intel HD) es la causa #1 de crashes
// al abrir Minecraft con mods, así que se avisa.

const os = require('os');
const { execFile } = require('child_process');
const { app } = require('electron');

let gpuCache = null;

const DRIVER_LINKS = {
  nvidia: 'https://www.nvidia.com/es-la/geforce/drivers/',
  amd: 'https://www.amd.com/es/support/download/drivers.html',
  intel: 'https://www.intel.la/content/www/xl/es/support/detect.html'
};

function vendorOf(text) {
  const t = String(text || '').toLowerCase();
  if (t.includes('nvidia')) return 'nvidia';
  if (t.includes('amd') || t.includes('advanced micro') || t.includes('radeon') || t.includes('ati ')) return 'amd';
  if (t.includes('intel')) return 'intel';
  if (t.includes('microsoft basic') || t.includes('basic display')) return 'basic';
  return 'other';
}

function parsePsDate(value) {
  if (!value) return null;
  const m = String(value).match(/\/Date\((\d+)/); // PowerShell 5: "/Date(1690156800000)/"
  if (m) return new Date(parseInt(m[1], 10));
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function windowsGpus() {
  return new Promise((resolve) => {
    const cmd = 'Get-CimInstance Win32_VideoController | Select-Object Name,DriverVersion,DriverDate,AdapterCompatibility,AdapterRAM | ConvertTo-Json -Compress';
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', cmd], { windowsHide: true, timeout: 10000 }, (err, stdout) => {
      if (err || !stdout) return resolve([]);
      try {
        const data = JSON.parse(stdout);
        const list = Array.isArray(data) ? data : [data];
        resolve(list.map((g) => ({
          name: g.Name || 'GPU',
          vendor: vendorOf(`${g.AdapterCompatibility} ${g.Name}`),
          driverVersion: g.DriverVersion || '',
          driverDate: parsePsDate(g.DriverDate),
          vramMb: g.AdapterRAM ? Math.round(Number(g.AdapterRAM) / 1048576) : null
        })));
      } catch (e) {
        resolve([]);
      }
    });
  });
}

async function chromiumGpus() {
  try {
    const info = await app.getGPUInfo('complete');
    return (info.gpuDevice || []).map((d) => {
      const vendorHex = Number(d.vendorId).toString(16);
      const vendor = { '10de': 'nvidia', '1002': 'amd', '8086': 'intel' }[vendorHex] || vendorOf(d.driverVendor || d.deviceString);
      return { name: d.deviceString || `${vendor.toUpperCase()} GPU`, vendor, driverVersion: d.driverVersion || '', driverDate: null, active: !!d.active };
    });
  } catch (err) {
    return [];
  }
}

function assess(gpu) {
  if (gpu.vendor === 'basic') {
    return { status: 'missing', message: 'Your graphics driver is not installed. Minecraft will run very badly or not at all.' };
  }
  if (!gpu.driverDate) return { status: 'unknown', message: '' };
  const months = Math.floor((Date.now() - gpu.driverDate.getTime()) / (30.4 * 86400000));
  gpu.driverAgeMonths = months;
  const limit = gpu.vendor === 'intel' ? 12 : 18;
  if (months >= 30) return { status: 'very-old', message: `Your ${gpu.name} driver is ${Math.floor(months / 12)} years old. Updating it usually fixes crashes and black screens.` };
  if (months >= limit) return { status: 'old', message: `Your ${gpu.name} driver is over ${months} months old. Consider updating it.` };
  return { status: 'ok', message: '' };
}

async function getGpuReport() {
  if (gpuCache) return gpuCache;
  let gpus = process.platform === 'win32' ? await windowsGpus() : [];
  if (!gpus.length) gpus = await chromiumGpus();

  const report = gpus.map((g) => {
    const a = assess(g);
    return {
      name: g.name,
      vendor: g.vendor,
      driverVersion: g.driverVersion,
      driverDate: g.driverDate ? g.driverDate.toISOString().slice(0, 10) : null,
      driverAgeMonths: g.driverAgeMonths == null ? null : g.driverAgeMonths,
      vramMb: g.vramMb || null,
      status: a.status,
      message: a.message,
      updateUrl: DRIVER_LINKS[g.vendor] || null
    };
  });

  const vendors = new Set(report.map((g) => g.vendor));
  const hybrid = vendors.has('intel') && (vendors.has('nvidia') || vendors.has('amd'));
  const worst = ['missing', 'very-old', 'old'].find((s) => report.some((g) => g.status === s)) || 'ok';

  gpuCache = {
    gpus: report,
    hybrid,
    worst,
    // Laptops con dos gráficas: Java a veces arranca en la integrada.
    tip: hybrid ? 'This PC has two graphics cards. If Minecraft runs slowly, set Java to "High performance" in Windows Settings > System > Display > Graphics.' : ''
  };
  return gpuCache;
}

function summaryLine(gpuReport) {
  if (!gpuReport || !gpuReport.gpus.length) return '';
  return gpuReport.gpus.map((g) => `${g.name}${g.driverVersion ? ` (driver ${g.driverVersion}${g.driverDate ? `, ${g.driverDate}` : ''})` : ''}`).join(' + ');
}

function osLine() {
  return `${os.type()} ${os.release()} ${os.arch()}`;
}

module.exports = { getGpuReport, summaryLine, osLine, vendorOf, parsePsDate };
