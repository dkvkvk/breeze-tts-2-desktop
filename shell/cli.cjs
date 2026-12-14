#!/usr/bin/env node
'use strict';

// API-only client: never load the desktop runtime, read its config, or follow arbitrary artifact URLs.
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { setTimeout: sleep } = require('node:timers/promises');

const usage = [
  'VoiceTrack CLI · Node.js 22+ · add --json for machine-readable output',
  '  status | voices | lexicon [--preview TEXT]',
  '  outputs [--search TEXT] [--limit 1..100]',
  '  synth --in FILE --out FILE [--title TITLE] [--voice ID] [--format wav|mp3|stems]',
  '        [--preset raw|audiobook|podcast] [--srt FILE]',
  'Requires VOICETRACK_AGENT_TOKEN and the running desktop service on loopback.'
].join('\n');
const args = process.argv.slice(2);
const asJson = args.includes('--json');
const formats = { wav: 'chapter.wav', mp3: 'chapter.mp3', stems: 'chapter-stems.zip' };

function parse() {
  const [cmd, ...rest] = args.filter(x => x !== '--json');
  const allowed = { status: [], voices: [], lexicon: ['preview'], outputs: ['search', 'limit'],
    synth: ['in', 'out', 'title', 'voice', 'format', 'preset', 'srt'] };
  if (!Object.hasOwn(allowed, cmd)) throw new Error('命令无效。使用 --help 查看示例。');
  const opts = Object.create(null);
  for (let i = 0; i < rest.length; i += 2) {
    const key = rest[i].slice(2), value = rest[i + 1];
    if (!rest[i].startsWith('--') || !allowed[cmd].includes(key) || Object.hasOwn(opts, key) ||
        !value || value.startsWith('--')) throw new Error('选项无效、重复或缺少参数。');
    opts[key] = value;
  }
  return { cmd, opts };
}

function api() {
  const base = process.env.VOICETRACK_API_BASE || 'http://127.0.0.1:18080';
  const match = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::([1-9][0-9]{0,4}))?(?:\/api\/v1)?\/?$/i.exec(base);
  if (!match || +match[1] > 65535) throw new Error('只允许使用本机 HTTP 回环地址。');
  const root = 'http://127.0.0.1:' + (match[1] || '80') + '/api/v1/';
  const token = process.env.VOICETRACK_AGENT_TOKEN;
  if (!token || token.length < 24 || /[\r\n]/.test(token)) throw new Error('请设置 VOICETRACK_AGENT_TOKEN。');
  async function request(route, body) {
    const headers = { Authorization: 'Bearer ' + token };
    if (body) headers['Content-Type'] = 'application/json';
    if (route === 'jobs' && body) headers['Idempotency-Key'] = randomUUID();
    const res = await fetch(root + route, {
      headers, method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(600000), redirect: 'error'
    }).catch(() => { throw new Error('无法连接本机服务，请确认应用已启动、端口正确。'); });
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error('本机请求失败（HTTP ' + res.status + '）。' + (res.status === 401 ? '请确认令牌有效。' : ''));
    }
    return res;
  }
  return { request, data: async (...params) => (await request(...params)).json() };
}

function outputPaths(opts) {
  if (!opts.in || !opts.out) throw new Error('synth 需要 --in 和 --out。');
  const targets = [opts.out, opts.srt].filter(Boolean).map(file => path.resolve(file));
  if (new Set(targets.map(x => x.toLowerCase())).size !== targets.length) throw new Error('音频与字幕路径不能相同。');
  for (const file of targets) {
    if (!fs.statSync(path.dirname(file)).isDirectory() || fs.lstatSync(file, { throwIfNoEntry: false })) {
      throw new Error('输出目录不存在，或文件已存在。为避免覆盖，请另选文件名。');
    }
  }
  return targets;
}

async function saveArtifacts(client, jobId, targets, format, preset) {
  const staged = [], created = [];
  const routes = [formats[format] + '?masterPreset=' + preset, 'chapter.srt'];
  try {
    for (const [i, target] of targets.entries()) {
      const part = path.join(path.dirname(target), '.vt-' + randomUUID() + '.part');
      const res = await client.request('jobs/' + jobId + '/artifacts/' + routes[i]);
      const fd = fs.openSync(part, 'wx', 0o600);
      staged.push(part);
      await pipeline(res.body, fs.createWriteStream(part, { fd }));
      if (!fs.statSync(part).size) throw new Error('成品内容为空。');
    }
    for (const [i, target] of targets.entries()) {
      fs.copyFileSync(staged[i], target, fs.constants.COPYFILE_EXCL);
      created.push(target);
    }
  } catch (error) {
    for (const file of created) fs.rmSync(file, { force: true });
    throw error;
  } finally {
    for (const file of staged) fs.rmSync(file, { force: true });
  }
}

async function synth(client, opts) {
  const { format = 'wav', preset = 'raw' } = opts;
  if (!Object.hasOwn(formats, format) || !['raw', 'audiobook', 'podcast'].includes(preset)) {
    throw new Error('格式或母带预设无效。');
  }
  const targets = outputPaths(opts);
  const file = fs.lstatSync(opts.in);
  if (!file.isFile() || file.size > 400000) throw new Error('请输入不超过 10 万字的 UTF-8 文本。');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(opts.in)).trim();
  if (!text || text.length > 100000 || text.includes('\0')) throw new Error('请输入不超过 10 万字的 UTF-8 文本。');
  const title = opts.title || path.parse(opts.in).name.slice(0, 100);
  const task = await client.data('jobs', { text, voiceId: opts.voice, title, format, masterPreset: preset });
  if (!/^[a-z0-9-]{1,64}$/i.test(task.id)) throw new Error('任务标识无效。');
  const start = Date.now();
  let stage = task;
  while (['queued', 'running'].includes(stage.state)) {
    if (Date.now() - start > 6 * 3600000) throw new Error('等待超时，可在应用中查看原任务。');
    if (!asJson) process.stderr.write(stage.state + ' ' + stage.completed + '/' + stage.total + '\r');
    await sleep(350);
    stage = await client.data('jobs/' + task.id);
  }
  if (stage.state !== 'complete') throw new Error('任务未完成，请在应用中检查模型与音色。');
  await saveArtifacts(client, task.id, targets, format, preset);
  return { id: task.id, state: stage.state, format, out: targets[0], srt: targets[1] || null };
}

async function main() {
  if (!args.length || args.includes('--help')) return console.log(usage);
  const { cmd, opts } = parse();
  const client = api();
  let result;
  if (cmd === 'status') result = await client.data('health');
  if (cmd === 'voices') result = await client.data('voices?names=1');
  if (cmd === 'lexicon') result = opts.preview ? await client.data('lexicon/preview', { text: opts.preview }) : await client.data('lexicon');
  if (cmd === 'outputs') {
    if (opts.limit && !/^(?:[1-9]\d?|100)$/.test(opts.limit)) throw new Error('limit 应在 1 到 100 之间。');
    result = await client.data('outputs?' + new URLSearchParams({ keyword: opts.search || '', limit: opts.limit || '50' }));
  }
  if (cmd === 'synth') result = await synth(client, opts);
  console.log(JSON.stringify(result, null, asJson ? undefined : 2));
}

main().catch(error => {
  const message = error.code || error instanceof SyntaxError ? '无法读写本地文件或解析服务响应，请检查路径及文件格式。' : error.message;
  console.error(asJson ? JSON.stringify({ error: message }) : message);
  process.exitCode = 1;
});
