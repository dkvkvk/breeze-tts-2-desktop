'use strict';

const RELEASES_API = 'https://api.github.com/repos/dkvkvk/breeze-tts-2-desktop/releases/latest';
const RELEASES_LATEST = 'https://github.com/dkvkvk/breeze-tts-2-desktop/releases/latest';
const RELEASES_PAGE = 'https://github.com/dkvkvk/breeze-tts-2-desktop/releases';
const JSDELIVR_PKG = 'https://cdn.jsdelivr.net/gh/dkvkvk/breeze-tts-2-desktop@main/shell/package.json';
const RAW_PKG = 'https://raw.githubusercontent.com/dkvkvk/breeze-tts-2-desktop/main/shell/package.json';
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

function buildResult(currentVersion, latestVersion, releaseUrl, notes, source, now) {
  const cleanLatest = String(latestVersion || '').replace(/^v/i, '').trim();
  if (!parseSemver(cleanLatest)) throw new Error('未解析到有效的远端版本号');
  const safeUrl = typeof releaseUrl === 'string' && releaseUrl.startsWith('https://github.com/')
    ? releaseUrl
    : RELEASES_PAGE;
  return {
    ok: true,
    hasUpdate: compareSemver(cleanLatest, currentVersion) > 0,
    currentVersion,
    latestVersion: cleanLatest,
    releaseUrl: safeUrl,
    notes: typeof notes === 'string' ? notes.trim().slice(0, 600) : '',
    source,
    checkedAt: now
  };
}

async function fetchFromApi(currentVersion, fetcher, now) {
  const response = await fetcher(RELEASES_API, {
    headers: {
      'Accept': 'application/vnd.github+json',
      'User-Agent': 'VoiceTrackStudio/' + currentVersion
    },
    signal: AbortSignal.timeout(7000)
  });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  const data = await response.json();
  return buildResult(currentVersion, data?.tag_name, data?.html_url, data?.body, 'GitHub API', now);
}

async function fetchFromReleaseRedirect(currentVersion, fetcher, now) {
  const response = await fetcher(RELEASES_LATEST, {
    method: 'HEAD',
    redirect: 'manual',
    headers: { 'User-Agent': 'VoiceTrackStudio/' + currentVersion },
    signal: AbortSignal.timeout(7000)
  });
  const location = response.headers?.get?.('location') || response.url || '';
  const match = /\/releases\/tag\/v?(\d+\.\d+\.\d+[^/?#]*)/i.exec(location);
  if (!match) throw new Error('未检测到版本跳转（HTTP ' + response.status + '）');
  const url = location.startsWith('https://github.com/') ? location : (RELEASES_PAGE + '/tag/v' + match[1]);
  return buildResult(currentVersion, match[1], url, '', 'GitHub Releases', now);
}

async function fetchFromPkgJson(pkgUrl, sourceName, currentVersion, fetcher, now) {
  const response = await fetcher(pkgUrl, {
    headers: { 'User-Agent': 'VoiceTrackStudio/' + currentVersion },
    signal: AbortSignal.timeout(7000)
  });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  const data = await response.json();
  return buildResult(currentVersion, data?.version, RELEASES_PAGE, '', sourceName, now);
}

function defaultFetcher() {
  if (process.versions && process.versions.electron) {
    try {
      const { net } = require('electron');
      if (net && typeof net.fetch === 'function') return (...args) => net.fetch(...args);
    } catch { /* Running outside Electron. */ }
  }
  return fetch;
}

async function checkForUpdates(currentVersion, fetcher, { force = false } = {}) {
  const useDefault = !fetcher;
  const activeFetch = fetcher || defaultFetcher();
  const now = Date.now();
  if (!force && useDefault && cachedCheck && cachedCheck.currentVersion === currentVersion &&
      now - cachedCheck.checkedAt < CACHE_TTL_MS) {
    return cachedCheck;
  }

  const attempts = [
    () => fetchFromApi(currentVersion, activeFetch, now),
    () => fetchFromReleaseRedirect(currentVersion, activeFetch, now),
    () => fetchFromPkgJson(JSDELIVR_PKG, 'jsDelivr', currentVersion, activeFetch, now),
    () => fetchFromPkgJson(RAW_PKG, 'GitHub Raw', currentVersion, activeFetch, now)
  ];

  let lastErr;
  for (const run of attempts) {
    try {
      const result = await run();
      if (useDefault) cachedCheck = result;
      return result;
    } catch (e) {
      lastErr = e;
    }
  }
  throw new Error('无法获取最新版本信息（' + ((lastErr && lastErr.message) || '网络异常') + '）');
}

function clearCache() { cachedCheck = null; }

module.exports = { parseSemver, compareSemver, checkForUpdates, clearCache, RELEASES_PAGE };
