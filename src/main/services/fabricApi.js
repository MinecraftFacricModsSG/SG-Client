const { fetchWithTimeout } = require('../launcher/downloader');

const FABRIC_LOADER_URL = 'https://meta.fabricmc.net/v2/versions/loader';
const TTL_MS = 10 * 60 * 1000;
let memo = null;

async function getFabricLoaderVersions() {
  if (memo && Date.now() - memo.at < TTL_MS) return memo.data;

  const res = await fetchWithTimeout(FABRIC_LOADER_URL, { timeoutMs: 10000 }).catch(() => null);
  if (!res || !res.ok) throw new Error('Could not fetch the list of Fabric Loader versions.');

  const data = (await res.json()).map((entry) => entry.loader.version);
  memo = { at: Date.now(), data };
  return data;
}

module.exports = { getFabricLoaderVersions };
