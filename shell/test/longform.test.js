'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { splitScript, createJob, runJob, wav, srt, encodeDraft, decodeDraft } = require('../../src/ui/longform');

function pcm(...chunks) {
  const body = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    }
  });
  return new Response(body, { headers: { 'Content-Type': 'audio/pcm; rate=24000' } });
}

test('preserves explicit line breaks and splits long lines on nearby punctuation', () => {
  const sentence = '句'.repeat(72) + '。';
  assert.deepEqual(splitScript('  第一段  \r\n\r\n第二段\r' + sentence + '段'.repeat(57)),
    ['第一段', '第二段', sentence, '段'.repeat(57)]);
  assert.deepEqual(splitScript('声'.repeat(99) + '🙂继续'), ['声'.repeat(99) + '🙂', '继续']);
  assert.throws(() => splitScript('声'.repeat(12001)), /12000/);
  assert.throws(() => splitScript('台词\n'.repeat(201)), /200/);
});

test('resumes a failed segment and exports WAV and SRT from the same timeline', async () => {
  const job = createJob(['第一段', '第二段'], 250);
  const signal = new AbortController().signal;
  const progress = [];
  const first = new Uint8Array(48000).fill(1);
  const second = new Uint8Array(24000).fill(2);

  await assert.rejects(runJob(job, async piece => piece === '第一段'
    ? pcm(first.subarray(0, 5), first.subarray(5))
    : new Response('模型未就绪', { status: 503 }), signal, marker => progress.push(marker)), /503.*模型未就绪/);
  assert.deepEqual(progress, [0, null, 1]);
  assert.equal(job.samples, 24000);
  assert.equal(job.completed.length, 1);

  await runJob(job, async piece => {
    assert.equal(piece, '第二段');
    return pcm(second);
  }, signal, () => {});
  const data = Buffer.from(await wav(job.completed, job.gapSamples).arrayBuffer());
  assert.equal(data.toString('ascii', 0, 4), 'RIFF');
  assert.equal(data.readUInt32LE(4), data.length - 8);
  assert.equal(data.readUInt16LE(22), 1);
  assert.equal(data.readUInt32LE(24), 24000);
  assert.equal(data.readUInt16LE(34), 16);
  assert.equal(data.readUInt32LE(40), 84000);
  assert.deepEqual(data.subarray(44, 48044), Buffer.from(first));
  assert.deepEqual(data.subarray(48044, 60044), Buffer.alloc(12000));
  assert.deepEqual(data.subarray(60044), Buffer.from(second));
  assert.equal(srt(job.completed), '1\r\n00:00:00,000 --> 00:00:01,000\r\n第一段\r\n\r\n' +
    '2\r\n00:00:01,250 --> 00:00:01,750\r\n第二段\r\n');
});

test('cancels an in-flight segment without recording its partial audio', async () => {
  const job = createJob(['甲', '乙', '丙'], 0);
  const controller = new AbortController();
  const calls = [];
  await assert.rejects(runJob(job, async piece => {
    calls.push(piece);
    if (piece === '乙') controller.abort();
    return pcm(new Uint8Array(48));
  }, controller.signal, () => {}), { name: 'AbortError' });
  assert.deepEqual(calls, ['甲', '乙']);
  assert.deepEqual(job.completed.map(clip => clip.text), ['甲']);
});

test('rejects unexpected and truncated audio without advancing the job', async () => {
  const job = createJob(['甲'], 0);
  const signal = new AbortController().signal;
  await assert.rejects(runJob(job, async () => new Response('{"error":1}'), signal, () => {}), /PCM/);
  await assert.rejects(runJob(job, async () => pcm(new Uint8Array(3)), signal, () => {}), /不完整/);
  await assert.rejects(runJob(job, async () => pcm(), signal, () => {}), /为空/);
  assert.equal(job.completed.length, 0);
  assert.equal(job.samples, 0);
});

test('round-trips a portable draft and rejects malformed settings', () => {
  const settings = { text: '白云\n蓝天', instruction: '温和旁白', voiceId: 'narrator', pauseMs: 500 };
  assert.deepEqual(decodeDraft(encodeDraft({ ...settings, audio: ['generated pcm'] })), settings);
  assert.throws(() => decodeDraft('{'), /无法读取/);
  assert.throws(() => decodeDraft('{"format":"breeze-longform","version":2}'), /不支持/);
  assert.throws(() => encodeDraft({ ...settings, pauseMs: 193 }), /字段无效/);
  assert.throws(() => encodeDraft({ ...settings, text: '' }), /没有可合成/);
});

function manuscript(lines, pauseMs = 0) {
  return { workspace: 'longform', source: lines.join('\n'), pauseMs, incremental: true,
    roles: [{ id: 'narrator', name: '旁白', voiceId: 'reader', instruction: '' }],
    segments: lines.map(text => ({ text, speakerId: 'narrator' })) };
}

test('desktop longform edits reuse 19 original recordings and rebuild timing without speech calls', async t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const http = require('node:http');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'longform-edit-'));
  const calls = [];
  const servers = [];
  t.after(async () => {
    for (const server of servers) {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  const engine = http.createServer(async (req, res) => {
    if (req.url === '/v1/voices') return res.end(JSON.stringify([{ id: 'reader', saved: true }]));
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const form = await new Request('http://localhost/', {
      method: 'POST', headers: req.headers, body: Buffer.concat(chunks)
    }).formData();
    calls.push(form.get('text'));
    res.writeHead(200, { 'Content-Type': 'audio/pcm' });
    res.end(Buffer.alloc(4800, calls.length));
  });
  await new Promise(resolve => engine.listen(0, '127.0.0.1', resolve));
  servers.push(engine);
  const modelPath = path.join(root, 'test.gguf');
  const voicesDir = path.join(root, 'voices');
  fs.mkdirSync(voicesDir);
  fs.writeFileSync(modelPath, 'test');
  const desktopToken = 'test-longform-desktop-token';
  let base;
  async function open() {
    const { server, port } = await require('../server').start({
      port: 0, desktopToken, srvPort: engine.address().port, uiDir: path.resolve(__dirname, '../../src/ui'),
      backend: { getPaths: () => ({ dataRoot: root, modelPath, voicesDir }), status: () => ({ serverReady: true }) }
    });
    servers.push(server);
    base = 'http://127.0.0.1:' + port;
  }
  async function send(route, method = 'GET', body) {
    const result = await fetch(base + route, { method, body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', 'X-VoiceTrack-Desktop': desktopToken } });
    if (!result.ok) assert.fail(await result.text());
    return result;
  }
  await open();
  const lines = Array.from({ length: 20 }, (_, i) => '第' + (i + 1) + '句。');
  const { id } = await (await send('/api/v1/jobs', 'POST', manuscript(lines))).json();
  const route = '/api/v1/jobs/' + id;
  const complete = () => t.waitFor(async () => {
    const job = await (await send(route)).json();
    assert.equal(job.state, 'complete', job.error || job.state);
  }, { timeout: 6000 });
  const plan = async spec => (await (await send(route + '/plan', 'POST', spec)).json()).readySegments;
  const wavBytes = async () => Buffer.from(await (await send(route + '/partial/chapter.wav')).arrayBuffer());
  await complete();
  assert.deepEqual(calls, lines);
  const original = await wavBytes();
  await open();
  const output = (await (await send('/local/outputs')).json()).items[0];
  assert.equal(output.projectRef.id, id);
  const { renderId } = output.projectRef;
  const link = route + '/project?renderId=' + renderId + '&start=725&end=800';
  assert.equal((await (await send(link)).json()).segmentIndex, 7);
  lines[7] = '行长来了。';
  const changed = manuscript(lines);
  assert.deepEqual(await plan(changed), lines.map((_, i) => i).filter(i => i !== 7));
  await send(route + '/retake', 'POST', { renderId, segmentIndex: 7, text: lines[7] });
  await complete();
  const stale = await fetch(base + link, { headers: { 'X-VoiceTrack-Desktop': desktopToken } });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).code, 'stale_recording');
  const outputs = (await (await send('/local/outputs')).json()).items;
  assert.equal(outputs.length, 2);
  assert.notEqual(outputs[0].projectRef.renderId, renderId);
  assert.deepEqual(Buffer.from(await (await send('/local/outputs/' + output.id + '/audio')).arrayBuffer()), original);
  assert.deepEqual(calls.slice(20), ['行长来了。']);
  const edited = await wavBytes();
  assert.deepEqual(edited.subarray(0, 44 + 7 * 4800), original.subarray(0, 44 + 7 * 4800));
  assert.deepEqual(edited.subarray(44 + 8 * 4800), original.subarray(44 + 8 * 4800));
  assert.equal(edited[44 + 7 * 4800], 21);
  await send(route, 'PATCH', manuscript(lines, 250));
  await complete();
  assert.equal(calls.length, 21);
  assert.equal((await wavBytes()).length, 44 + 20 * 4800 + 19 * 12000);
  const subtitles = await (await send(route + '/partial/chapter.srt')).text();
  assert.match(subtitles, /00:00:02,450 --> 00:00:02,550\r\n行长来了。/);
  await send('/local/lexicon', 'POST', { pattern: '行长', replacement: '航掌' });
  assert.equal((await plan(changed)).length, 19);
  await send(route, 'PATCH', changed);
  await complete();
  assert.deepEqual(calls.slice(21), ['航掌来了。']);
  assert.match(await (await send(route + '/partial/chapter.srt')).text(), /行长来了。/);
  const other = manuscript(lines);
  other.roles[0].instruction = '温柔';
  assert.deepEqual(await plan(other), []);
  other.roles[0].instruction = '';
  other.roles[0].voiceId = 'different';
  assert.deepEqual(await plan(other), []);
  fs.writeFileSync(path.join(voicesDir, 'reader.breeze'), 'new voice');
  assert.deepEqual(await plan(changed), []);
  fs.unlinkSync(path.join(voicesDir, 'reader.breeze'));
  fs.appendFileSync(modelPath, 'new model');
  assert.deepEqual(await plan(changed), []);
});

test('insertions, repeated lines and retries keep the corresponding original takes and seeds', async t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'longform-slots-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const calls = [];
  let fail = false;
  const open = () => require('../chapter-jobs').createChapterJobs({
    root, chapter: require('../../src/ui/chapter'), audio: require('../../src/ui/longform'),
    modelPath: () => 'fixture', request: async piece => {
      calls.push(piece.text);
      if (fail && piece.text === '再见。') return new Response('test', { status: 503 });
      return pcm(new Uint8Array(4800).fill(calls.length));
    }
  });
  let jobs = open();
  const lines = ['出发吗？', '好。', '休息吗？', '好。', '结束。'];
  const spec = manuscript(lines);
  const { id } = jobs.create(spec, null, { origin: 'desktop' });
  async function done(state = 'complete') {
    await t.waitFor(() => assert.equal(jobs.isBusy(), false));
    assert.equal(jobs.status(id).state, state, jobs.status(id).error);
  }
  await done();
  spec.segments[3].seed = 123;
  jobs.revise(id, { ...spec, redoSegment: 3 });
  await done();
  assert.deepEqual(calls.slice(5), ['好。']);
  lines.unshift('开头。');
  jobs.revise(id, manuscript(lines));
  await done();
  assert.deepEqual(calls.slice(6), ['开头。']);
  assert.equal(jobs.project(id).chapter.segments[4].seed, 123);
  const sample = async segment => (await jobs.artifact(id, 'chapter.wav', { segment }))[44];
  assert.equal(await sample(2), 2);
  assert.equal(await sample(4), 6);
  lines.splice(1, 2);
  jobs.revise(id, manuscript(lines));
  await done();
  assert.equal(calls.length, 7);
  assert.equal(await sample(2), 6);
  fail = true;
  lines.push('明天。', '再见。');
  jobs.revise(id, manuscript(lines));
  await done('failed');
  fail = false;
  jobs = open();
  jobs.resume(id);
  await done();
  assert.deepEqual(calls.slice(7), ['明天。', '再见。', '再见。']);
  assert.equal(await sample(2), 6);
});

test('canceling an incremental edit keeps completed parts and protects a previously unarchived project', async t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'longform-stop-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const calls = [];
  let stop = true;
  const open = () => require('../chapter-jobs').createChapterJobs({
    root, chapter: require('../../src/ui/chapter'), audio: require('../../src/ui/longform'),
    modelPath: () => 'fixture',
    archiveOutput: () => { throw Object.assign(new Error('full'), { status: 409 }); },
    request: async (piece, signal) => {
      calls.push(piece.text);
      if (piece.text === '后天。' && stop) {
        return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
      }
      return pcm(new Uint8Array(4800).fill(calls.length));
    }
  });
  let jobs = open();
  const idle = () => t.waitFor(() => assert.equal(jobs.isBusy(), false));
  const old = jobs.create(manuscript(['今天。', '昨天。']), null, { origin: 'desktop' });
  await idle();
  const original = await jobs.artifact(old.id, 'chapter.wav');
  const next = jobs.revise(old.id, manuscript(['今天。', '明天。', '后天。']));
  assert.notEqual(next.id, old.id);
  await t.waitFor(() => assert.equal(calls.at(-1), '后天。'));
  jobs.cancel(next.id);
  await idle();
  assert.deepEqual(jobs.status(next.id).readySegments, [0, 1]);
  assert.equal(jobs.status(next.id).state, 'canceled');
  stop = false;
  jobs = open();
  jobs.resume(next.id);
  await idle();
  assert.equal(jobs.status(next.id).state, 'complete');
  assert.deepEqual(calls, ['今天。', '昨天。', '明天。', '后天。', '后天。']);
  assert.deepEqual(await jobs.artifact(old.id, 'chapter.wav'), original);
});

test('unverified legacy audio stays playable and is excluded from incremental plans', async t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'longform-old-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const open = () => require('../chapter-jobs').createChapterJobs({
    root, chapter: require('../../src/ui/chapter'), audio: require('../../src/ui/longform'),
    modelPath: () => 'fixture', request: async () => pcm(new Uint8Array(4800).fill(1))
  });
  const jobs = open();
  const spec = manuscript(['今天。', '明天。']);
  const { id } = jobs.create({ ...spec, workspace: 'chapter' }, null, { origin: 'desktop' });
  await t.waitFor(() => assert.equal(jobs.isBusy(), false));
  const file = path.join(root, id, 'job.json');
  const old = JSON.parse(fs.readFileSync(file));
  old.editor.workspace = 'longform';
  fs.writeFileSync(file, JSON.stringify(old));
  const restored = open();
  assert.deepEqual(restored.status(id).readySegments, [0, 1]);
  assert.equal((await restored.artifact(id, 'chapter.wav', { segment: 1 }))[44], 1);
  assert.deepEqual(restored.planLongform(id, spec), { legacy: true, modelChanged: false, readySegments: [] });
});
