'use strict';

const RELEASES_API = 'https://api.github.com/repos/dkvkvk/breeze-tts-2-desktop/releases/latest';
const RELEASES_PAGE = 'https://github.com/dkvkvk/breeze-tts-2-desktop/releases';
const CACHE_TTL_MS = 10 * 60 * 1000;

let cachedCheck = null;

function parseSemver(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/i.exec(String(value || '').trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}

async function checkForUpdates(currentVersion, fetcher = fetch, { force = false } = {}) {
  const now = Date.now();
  if (!force && fetcher === fetch && cachedCheck && cachedCheck.currentVersion === currentVersion &&
      now - cachedCheck.checkedAt < CACHE_TTL_MS) {
    return cachedCheck;
  }
  const response = await fetcher(RELEASES_API, {
    headers: {
      'Accept': 'application/vnd.github+json',
      'User-Agent': 'VoiceTrackStudio/' + currentVersion
    },
    signal: AbortSignal.timeout(8000)
  });
  if (!response.ok) throw new Error('无法获取最新版本信息（HTTP ' + response.status + '）');
  const data = await response.json();
  const latestVersion = String(data?.tag_name || '').replace(/^v/i, '');
  if (!parseSemver(latestVersion)) throw new Error('未解析到有效的远端版本号');
  const hasUpdate = compareSemver(latestVersion, currentVersion) > 0;
  const releaseUrl = typeof data?.html_url === 'string' && data.html_url.startsWith('https://github.com/')
    ? data.html_url
    : RELEASES_PAGE;
  const notes = typeof data?.body === 'string' ? data.body.trim().slice(0, 600) : '';
  const result = { ok: true, hasUpdate, currentVersion, latestVersion, releaseUrl, notes, checkedAt: now };
  if (fetcher === fetch) cachedCheck = result;
  return result;
}

function clearCache() { cachedCheck = null; }

module.exports = { parseSemver, compareSemver, checkForUpdates, clearCache, RELEASES_PAGE };
