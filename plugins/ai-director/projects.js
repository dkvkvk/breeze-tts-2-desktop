'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const maximumShots = 1000;
const maximumTakeBytes = 44 + 35 * 24000 * 2;

function failure(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function inside(root, name) {
  const target = path.resolve(root, name);
  const relative = path.relative(root, target);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw failure('工程路径无效。', 404);
  return target;
}

function regular(target, directory = false) {
  const stat = fs.lstatSync(target, { throwIfNoEntry: false });
  return directory ? stat?.isDirectory() : stat?.isFile();
}

function atomic(target, value) {
  const temp = target + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, value, { flag: 'wx' });
    fs.renameSync(temp, target);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

const text = (value, max) => typeof value === 'string' ? value.slice(0, max) : '';
const number = (value, min, max, fallback) => Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;

function projectBoard(value) {
  if (value == null) return null;
  if (!Array.isArray(value.cast) || value.cast.length > 100 ||
      !Array.isArray(value.shots) || value.shots.length > maximumShots) {
    throw failure('剧组最多 100 个角色，每个工程最多 1000 镜。');
  }
  const seen = new Set();
  const shots = value.shots.map((shot, index) => {
    if (!idPattern.test(shot?.id || '') || seen.has(shot.id)) throw failure('镜头编号无效或重复。');
    seen.add(shot.id);
    return {
      id: shot.id,
      index: index + 1,
      scene: text(shot.scene, 120),
      speaker: text(shot.speaker, 40) || '旁白',
      text: text(shot.text, 1000),
      instruction: text(shot.instruction, 2000),
      cfgScale: number(shot.cfgScale, 1, 3, 1.6),
      pauseMs: number(shot.pauseMs, 0, 3000, 550)
    };
  });
  const cast = value.cast.filter(role => role && typeof role.name === 'string' && role.name.trim()).map(role => ({
    name: text(role.name, 40),
    voiceId: text(role.voiceId, 128),
    voiceDesign: text(role.voiceDesign, 2000)
  }));
  return { title: text(value.title, 80), cast, shots };
}

function readDraft(value) {
  if (typeof value?.article !== 'string' || value.article.length > 300000) throw failure('文稿限 30 万字符。');
  return {
    title: text(value.title, 80).trim() || '未命名工程',
    article: value.article,
    style: ['audiobook', 'video', 'podcast', 'listening'].includes(value.style) ? value.style : 'audiobook',
    autoLock: value.autoLock !== false,
    board: projectBoard(value.board),
    previous: projectBoard(value.previous)
  };
}

function wavDuration(wav) {
  if (!Buffer.isBuffer(wav) || wav.length <= 44 || wav.length > maximumTakeBytes ||
      wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 16) !== 'WAVEfmt ' ||
      wav.readUInt32LE(16) !== 16 || wav.readUInt16LE(20) !== 1 || wav.readUInt16LE(22) !== 1 ||
      wav.readUInt32LE(24) !== 24000 || wav.readUInt16LE(34) !== 16 || wav.toString('ascii', 36, 40) !== 'data' ||
      wav.readUInt32LE(40) !== wav.length - 44 || (wav.length - 44) % 2) {
    throw failure('单镜音频必须是 24 kHz 单声道 PCM WAV，最长 35 秒。');
  }
  return (wav.length - 44) / 48000;
}

function createProjects(dataDir) {
  const root = path.resolve(dataDir, 'projects');
  const projectFolder = id => {
    if (!idPattern.test(id)) throw failure('工程编号无效。', 404);
    return inside(root, id);
  };
  const recordPath = id => inside(projectFolder(id), 'project.json');
  const takePath = (id, takeId) => {
    if (!idPattern.test(takeId)) throw failure('Take 编号无效。', 404);
    return inside(projectFolder(id), takeId + '.wav');
  };
  const save = project => atomic(recordPath(project.id), JSON.stringify(project) + '\n');
  const takeIds = sets => Object.values(sets).flatMap(group => group.takes.map(take => take.id));
  const discard = (id, ids) => {
    for (const takeId of ids) {
      const file = takePath(id, takeId);
      if (regular(file)) fs.rmSync(file, { force: true });
    }
  };

  function get(id) {
    if (!regular(root, true) || !regular(projectFolder(id), true) || !regular(recordPath(id))) {
      throw failure('找不到工程。', 404);
    }
    const record = JSON.parse(fs.readFileSync(recordPath(id), 'utf8'));
    if (record.id !== id || record.version !== 1) throw failure('工程文件不可读取。', 500);
    return record;
  }

  function list() {
    if (!regular(root, true)) return [];
    const projects = [];
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !idPattern.test(entry.name)) continue;
      try {
        const { id, title, updatedAt, board } = get(entry.name);
        projects.push({ id, title, updatedAt, shots: board?.shots.length || 0 });
      } catch { /* An unreadable engineering folder is excluded from history. */ }
    }
    return projects.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  function create(draft) {
    const record = { ...readDraft(draft), id: randomUUID(), version: 1, revision: 1, updatedAt: Date.now(), media: {} };
    fs.mkdirSync(root, { recursive: true });
    if (!regular(root, true)) throw failure('工程目录无效。', 500);
    fs.mkdirSync(projectFolder(record.id));
    try { save(record); }
    catch (error) { fs.rmdirSync(projectFolder(record.id)); throw error; }
    return record;
  }

  function update(id, draft) {
    const record = get(id);
    if (draft?.revision !== record.revision) throw failure('工程已在另一处更新，请重新打开。', 409);
    const next = readDraft(draft);
    const allowed = new Set([...(next.board?.shots || []), ...(next.previous?.shots || [])].map(shot => shot.id));
    const media = Object.fromEntries(Object.entries(record.media).filter(([shotId]) => allowed.has(shotId)));
    const removed = takeIds(Object.fromEntries(Object.entries(record.media).filter(([shotId]) => !allowed.has(shotId))));
    const updated = { ...record, ...next, revision: record.revision + 1, media, updatedAt: Date.now() };
    save(updated);
    discard(id, removed);
    return updated;
  }

  function addTake(id, shotId, wav, settings) {
    const record = get(id);
    const shot = record.board?.shots.find(shot => shot.id === shotId);
    if (!shot) throw failure('找不到该镜头。', 404);
    const role = record.board.cast.find(role => role.name === shot.speaker);
    if (settings?.text !== shot.text || settings?.speaker !== shot.speaker || (settings.voiceId || '') !== (role?.voiceId || '')) {
      throw failure('镜头内容或角色已变更，请重新合成。', 409);
    }
    const take = {
      id: randomUUID(), createdAt: Date.now(), duration: wavDuration(wav),
      text: shot.text, spokenText: text(settings.spokenText, 2000) || shot.text, speaker: shot.speaker,
      voiceId: role?.voiceId || '', instruction: text(settings.instruction, 4000),
      cfgScale: number(settings.cfgScale, 1, 3, 1.6)
    };
    const previous = record.media[shotId] || { takes: [], locked: '' };
    const ordered = [take, ...previous.takes];
    const keep = ordered.slice(0, 3);
    const locked = ordered.find(item => item.id === previous.locked &&
      item.text === shot.text && item.speaker === shot.speaker && item.voiceId === take.voiceId);
    if (locked && !keep.includes(locked)) keep[2] = locked;
    const media = { takes: keep, locked: locked?.id || '' };
    record.media[shotId] = media;
    record.updatedAt = Date.now();
    const target = takePath(id, take.id);
    atomic(target, wav);
    try { save(record); }
    catch (error) { fs.rmSync(target, { force: true }); throw error; }
    discard(id, ordered.filter(value => !keep.includes(value)).map(value => value.id));
    return media;
  }

  function lockTake(id, shotId, takeId) {
    const record = get(id);
    const media = record.media[shotId];
    if (!media || !record.board?.shots.some(shot => shot.id === shotId) ||
        (takeId !== '' && !media.takes.some(take => take.id === takeId))) throw failure('找不到该 Take。', 404);
    media.locked = takeId;
    record.updatedAt = Date.now();
    save(record);
    return media;
  }

  function takeFile(id, shotId, takeId) {
    const record = get(id);
    const file = takePath(id, takeId);
    if (!record.media[shotId]?.takes.some(take => take.id === takeId) || !regular(file)) throw failure('找不到该 Take。', 404);
    return file;
  }

  function remove(id) {
    get(id);
    fs.rmSync(projectFolder(id), { recursive: true });
    return { ok: true };
  }

  return { list, create, get, update, remove, addTake, lockTake, takeFile };
}

module.exports = { createProjects, projectBoard, maximumShots, maximumTakeBytes };
