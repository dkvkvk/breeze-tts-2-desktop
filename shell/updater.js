'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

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

const downloadHosts = new Set(['github.com', 'release-assets.githubusercontent.com',
  'objects.githubusercontent.com', 'github-releases.githubusercontent.com']);

function checkedUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.port || url.username || url.password || !downloadHosts.has(url.hostname)) {
    throw new Error('已拦截非 GitHub 下载地址');
  }
  return url;
}

function installerName(version) {
  if (!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(version)) throw new Error('未解析到有效的远端版本号');
  return 'VoiceTrackStudio-Setup-' + version + '.exe';
}

function assetUrl(version, name, value) {
  const base = RELEASES_PAGE + '/download/';
  const url = checkedUrl(value || base + 'v' + version + '/' + name);
  const target = url.origin + url.pathname;
  if (target !== base + 'v' + version + '/' + name && target !== base + version + '/' + name) {
    throw new Error('安装包或校验文件地址与官方发布版本不符');
  }
  return url.href;
}

function buildResult(currentVersion, latestVersion, releaseUrl, notes, source, now, assets) {
  const cleanLatest = String(latestVersion || '').replace(/^v/i, '').trim();
  const assetName = installerName(cleanLatest);
  const files = Array.isArray(assets) ? assets : [];
  const setup = files.find(file => file?.name === assetName);
  const sums = files.find(file => file?.name === 'SHA256SUMS.txt');
  const safeUrl = typeof releaseUrl === 'string' && releaseUrl.startsWith(RELEASES_PAGE + '/tag/')
    ? releaseUrl
    : RELEASES_PAGE;
  return {
    ok: true,
    hasUpdate: compareSemver(cleanLatest, currentVersion) > 0,
    currentVersion,
    latestVersion: cleanLatest,
    assetName,
    assetSize: Number.isSafeInteger(setup?.size) && setup.size > 0 ? setup.size : 0,
    downloadUrl: assetUrl(cleanLatest, assetName, setup?.browser_download_url),
    sha256Url: assetUrl(cleanLatest, 'SHA256SUMS.txt', sums?.browser_download_url),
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
  return buildResult(currentVersion, data?.tag_name, data?.html_url, data?.body, 'GitHub API', now, data?.assets);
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

// Electron 45 cancels manual redirects without exposing Location. Replay only
// that hop on the same Chromium network stack, never following it implicitly.
function readRedirect(net, url, { method, headers, signal }) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const req = net.request({ url, method: method || 'GET', redirect: 'manual', cache: 'no-store' });
    for (const [key, value] of Object.entries(headers || {})) req.setHeader(key, value);
    const abort = () => { reject(signal.reason); req.abort(); };
    signal.addEventListener('abort', abort, { once: true });
    req.once('close', () => signal.removeEventListener('abort', abort));
    req.once('error', reject);
    req.once('redirect', (status, _method, location) => {
      resolve(new Response(null, { status, headers: { location } }));
      req.abort();
    });
    req.once('response', response => {
      reject(new Error('未能获取 GitHub 重定向地址（HTTP ' + response.statusCode + '）'));
      req.abort();
    });
    req.end();
  });
}

function defaultFetcher() {
  if (process.versions && process.versions.electron) {
    try {
      const { net } = require('electron');
      if (net && typeof net.fetch === 'function') return async (url, options) => {
        try { return await net.fetch(url, options); }
        catch (error) {
          if (options.redirect !== 'manual' || error.message !== 'Redirect was cancelled') throw error;
          return readRedirect(net, url, options);
        }
      };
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

async function fetchAsset(fetcher, url, signal) {
  for (let hop = 0; hop <= 5; hop++) {
    signal.throwIfAborted();
    const response = await fetcher(checkedUrl(url).href, { redirect: 'manual', signal, cache: 'no-store' });
    if (response.url) checkedUrl(response.url);
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    await response.body?.cancel();
    const next = response.headers.get('location');
    if (!next) throw new Error('GitHub 未返回下载地址');
    url = new URL(next, url).href;
  }
  throw new Error('GitHub 下载重定向次数过多');
}

async function expectedHash(info, fetcher, signal) {
  const response = await fetchAsset(fetcher, info.sha256Url, AbortSignal.any([signal, AbortSignal.timeout(30000)]));
  if (response.status === 404 || response.status === 410) {
    await response.body?.cancel();
    return null;
  }
  if (!response.ok) throw new Error('获取 SHA256SUMS.txt 失败（HTTP ' + response.status + '）');
  for (const line of (await response.text()).split(/\r?\n/)) {
    const match = /^([a-f0-9]{64})\s+\*?(.+)$/i.exec(line.trim());
    if (match && match[2] === info.assetName) return match[1].toLowerCase();
  }
  throw new Error('SHA256SUMS.txt 中没有此安装包的有效校验值');
}

async function inspectFile(file, signal) {
  const hash = createHash('sha256');
  let size = 0;
  let mz = false;
  const stat = await fs.promises.lstat(file);
  if (!stat.isFile()) throw new Error('安装包路径无效');
  for await (const chunk of fs.createReadStream(file, { signal })) {
    if (!size) mz = chunk[0] === 0x4d && chunk[1] === 0x5a;
    size += chunk.length;
    hash.update(chunk);
  }
  return { size, mz, digest: hash.digest('hex') };
}

function createUpdateManager({ directory = path.join(os.tmpdir(), 'VoiceTrackStudio-updates'), fetcher } = {}) {
  const idle = () => ({ state: 'idle', info: null, downloadedBytes: 0, totalBytes: 0,
    percent: 0, speedBps: 0, warning: '', error: '' });
  let status = idle();
  let active = null;
  let controller;
  let verified;
  let lastChunkAt = 0;
  const getStatus = () => ({ ...status, speedBps: Date.now() - lastChunkAt > 2000 ? 0 : status.speedBps });

  async function transfer(info, part, fetcher, signal) {
    const timeout = new AbortController();
    const combined = AbortSignal.any([signal, timeout.signal]);
    const timer = setTimeout(() => timeout.abort(), 45000);
    try {
      const response = await fetchAsset(fetcher, info.downloadUrl, combined);
      if (response.status !== 200 || !response.body) {
        await response.body?.cancel();
        throw new Error('下载安装包失败（HTTP ' + response.status + '）');
      }
      status.totalBytes = info.assetSize || Number(response.headers.get('content-length')) || 0;
      let start = Date.now(), last = 0;
      const progress = new Transform({
        transform(chunk, _encoding, callback) {
          timer.refresh();
          status.downloadedBytes += chunk.length;
          lastChunkAt = Date.now();
          const elapsed = Math.max(1, lastChunkAt - start);
          if (!status.speedBps || elapsed >= 500) {
            status.speedBps = Math.round((status.downloadedBytes - last) * 1000 / elapsed);
            start = lastChunkAt;
            last = status.downloadedBytes;
          }
          if (status.totalBytes) {
            status.percent = Math.min(100, Math.floor(status.downloadedBytes * 100 / status.totalBytes));
          }
          callback(null, chunk);
        }
      });
      await pipeline(Readable.fromWeb(response.body), progress, fs.createWriteStream(part, { flags: 'wx' }), { signal: combined });
    } catch (error) {
      if (timeout.signal.aborted) throw new Error('下载超时，请检查网络或系统代理');
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async function download(info, signal) {
    const name = installerName(info.latestVersion);
    if (!info.hasUpdate || info.assetName !== name) throw new Error('没有可用的更新安装包');
    info.downloadUrl = assetUrl(info.latestVersion, name, info.downloadUrl);
    info.sha256Url = assetUrl(info.latestVersion, 'SHA256SUMS.txt', info.sha256Url);
    const file = path.join(directory, name);
    const part = file + '.part';
    const request = fetcher || defaultFetcher();
    await fs.promises.mkdir(directory, { recursive: true });
    await fs.promises.rm(part, { force: true });
    let expected;
    try {
      if (fs.existsSync(file)) {
        status.state = 'verifying';
        expected = await expectedHash(info, request, signal);
        // Without an upstream hash never trust an executable left in TEMP.
        const cached = expected && await inspectFile(file, signal);
        if (cached && cached.mz && cached.digest === expected && (!info.assetSize || cached.size === info.assetSize)) {
          verified = { file, digest: expected };
          Object.assign(status, { state: 'ready', downloadedBytes: cached.size, totalBytes: cached.size, percent: 100 });
          return;
        }
        await fs.promises.rm(file, { force: true });
        status.state = 'downloading';
      }
      await transfer(info, part, request, signal);
      if (status.totalBytes && status.totalBytes !== status.downloadedBytes) throw new Error('安装包大小不符，下载可能不完整');
      Object.assign(status, { state: 'verifying', speedBps: 0, totalBytes: status.downloadedBytes, percent: 100 });
      if (expected === undefined) expected = await expectedHash(info, request, signal);
      const result = await inspectFile(part, signal);
      if (expected && result.digest !== expected) throw new Error('安装包 SHA-256 校验失败，已拒绝安装');
      if (!result.mz || !result.size || result.size !== status.downloadedBytes) throw new Error('安装包为空、不完整或缺少 MZ 文件头');
      signal.throwIfAborted();
      await fs.promises.rename(part, file);
      verified = { file, digest: result.digest };
      Object.assign(status, { state: 'ready', totalBytes: result.size, percent: 100,
        warning: expected ? '' : '发布页缺少 SHA256SUMS.txt，仅检查了文件大小和 MZ 文件头，无法核对发布方哈希。' });
    } catch (error) {
      await fs.promises.rm(part, { force: true });
      throw error;
    }
  }

  function startDownload(info) {
    if (active) return active;
    if (status.state === 'installing') return Promise.resolve(getStatus());
    controller = new AbortController();
    verified = null;
    status = { ...idle(), state: 'downloading', info: { ...info }, totalBytes: info.assetSize || 0 };
    active = download(status.info, controller.signal).catch(error => {
      if (controller.signal.aborted) status = idle();
      else {
        const stage = status.state === 'verifying' ? '校验安装包失败' : '下载更新失败';
        const reason = error.name === 'TimeoutError' ? '连接超时，请检查网络或系统代理' : error.message;
        Object.assign(status, { state: 'error', speedBps: 0, error: stage + '：' + reason });
      }
    }).finally(() => { active = null; }).then(getStatus);
    return active;
  }

  async function cancelDownload() {
    if (active) {
      controller.abort();
      await active;
    }
    return getStatus();
  }

  async function installUpdate(install) {
    if (status.state !== 'ready' || !verified || !install) {
      throw Object.assign(new Error('安装包尚未就绪'), { status: 409 });
    }
    status.state = 'installing';
    try {
      const actual = await inspectFile(verified.file);
      if (actual.digest !== verified.digest) {
        await fs.promises.rm(verified.file, { force: true });
        throw new Error('校验后安装包已被修改，请重新下载');
      }
      await install(verified.file);
    } catch (error) {
      status.state = 'error';
      status.error = error.code === 'ENOENT' ? '安装包不存在，请重新下载' : error.message;
    }
    return getStatus();
  }

  return { startDownload, cancelDownload, installUpdate, getStatus };
}

module.exports = { parseSemver, compareSemver, checkForUpdates, clearCache, RELEASES_PAGE,
  createUpdateManager, ...createUpdateManager() };
