'use strict';
// Read-only input: a matching 2.9.1 resources directory. Never launch its EXE.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const repo = path.resolve(__dirname, '../..');
const localRequire = require('node:module').createRequire(path.join(repo, 'shell/package.json'));
const asar = localRequire('@electron/asar');
const electron = localRequire('electron');
const patch = path.join(__dirname, 'voicetrack-2.9.1-output-capacity.patch');
if (!process.argv[2]) throw Error('请指定 2.9.1 的 resources 目录。');
const resources = path.resolve(process.argv[2]);
const archive = path.join(resources, 'app.asar');
const bundled = path.join(resources, 'bundled-plugins');
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase();
const original = '083B00F8E8FB8E01E2E66BD4E49FCAF789AAB729D97816EE18899B680936EA4E';
const registry = 'F1692967B655FC18F854BF4238830670B60CF969385A7343EBC125DC1B50E99A';
assert.equal(hash(archive), original, '2.9.1 程序包与验证基线不同');
assert.equal(hash(path.join(bundled, 'registry.json')), registry, '随附插件清单与验证基线不同');
assert.equal(hash(patch), '3A068D790DE4B10323404EC79E4CE864DC3CB8C3AF87BEC379DC52645CAAAE8E');

function verifyPlugins(dir, count) {
  const { plugins } = JSON.parse(fs.readFileSync(path.join(dir, 'registry.json'), 'utf8'));
  assert.equal(plugins.length, count);
  let total = 0;
  for (const plugin of plugins) for (const entry of plugin.files) {
    const file = path.join(dir, plugin.id, entry.path);
    assert.equal(fs.statSync(file).size, entry.bytes);
    assert.equal(hash(file), entry.sha256.toUpperCase(), entry.path);
    total++;
  }
  console.log(count + ' plugins, ' + total + ' file hashes verified');
}
verifyPlugins(bundled, 4);
const root = fs.mkdtempSync(path.join(repo, '.qa-291-'));
const scratch = path.basename(root);
const shell = path.join(root, 'shell');
const profile = path.join(root, 'profile');
const tmp = path.join(root, 'tmp');
const tests = ['outputs', 'output-index', 'output-capacity', 'output-delivery', 'output-retry', 'soundscape-mixer', 'video-dubbing-studio'];
const env = { ...process.env, BREEZE_DATA: profile, BREEZE_RUNTIME: path.join(root, 'runtime'),
  TEMP: tmp, TMP: tmp, TMPDIR: tmp, npm_config_offline: 'true' };
for (const key of ['ELECTRON_RUN_AS_NODE', 'VOICETRACK_DOC_SCREENSHOTS', 'VOICETRACK_SELFTEST_SCREENSHOT']) delete env[key];
const options = { env, windowsHide: true, cwd: root, encoding: 'utf8', timeout: 180000, maxBuffer: 4 * 1024 * 1024 };
try {
  fs.mkdirSync(tmp);
  fs.mkdirSync(profile);
  fs.writeFileSync(path.join(profile, '.isolated-qa'), scratch, { flag: 'wx' });
  asar.extractAll(archive, shell);
  assert.equal(JSON.parse(fs.readFileSync(path.join(shell, 'package.json'))).version, '2.9.1');
  const copy = (from, to) => fs.cpSync(from, to, { recursive: true, filter: file => {
    assert.ok(!fs.lstatSync(file).isSymbolicLink(), '拒绝复制链接');
    return true;
  } });
  copy(bundled, path.join(root, 'plugins'));
  copy(path.join(resources, 'presets'), path.join(shell, 'presets'));
  for (const flags of [['--check'], [], ['--reverse', '--check']]) {
    execFileSync('git', ['-c', 'core.autocrlf=false', 'apply', '--ignore-space-change',
      '--directory=' + scratch, ...flags, patch], { ...options, cwd: repo });
  }
  verifyPlugins(path.join(root, 'plugins'), 6);
  // The existing Node suites resolve renderer modules via ../../src/ui.
  copy(path.join(shell, 'ui'), path.join(root, 'src/ui'));
  fs.mkdirSync(path.join(shell, 'test'));
  const files = tests.map(name => path.join('shell', 'test', name + '.test.js'));
  for (const file of files) fs.copyFileSync(path.join(repo, file), path.join(root, file));
  execFileSync(process.execPath, ['--test', ...files], { ...options, stdio: 'inherit' });

  // Only the scratch test entry point is extended. No test hooks ship in the patch.
  fs.copyFileSync(path.join(__dirname, 'delivery-checks.cjs'), path.join(shell, 'delivery-checks.cjs'));
  const selftest = path.join(shell, 'selftest.js');
  const before = fs.readFileSync(selftest, 'utf8');
  const marker = '      await updateTest.run(w, check);';
  assert.equal(before.split(marker).length, 2);
  fs.writeFileSync(selftest, before.replace(marker, marker +
    "\n      await require('./delivery-checks.cjs')(w, check, paths.dataRoot);"));
  const report = execFileSync(electron, ['.', '--selftest-offline', '--disable-background-networking',
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows'], { ...options, cwd: shell });
  console.log(report);
  assert.doesNotMatch(report, /^FAIL/m);
  assert.match(report, /PASS .*满库后原索引逐字节保留/);
  assert.match(report, /PASS .*成品库和暂存同时失败/);
  assert.match(report, /PASS .*满库重试失败/);
  assert.match(report, /PASS .*双击只上传一次/);
  assert.match(report, /PASS .*刷新后只重试字幕/);
  assert.match(report, /PASS .*再次补字幕后只留一条成品/);
  console.log('Electron checks passed:', report.split('\n').filter(line => line.startsWith('PASS')).length);
  assert.equal(hash(archive), original);
  assert.equal(hash(path.join(bundled, 'registry.json')), registry);
} catch (error) {
  if (error.stdout) console.error(error.stdout);
  throw error;
} finally {
  assert.equal(path.dirname(fs.realpathSync(root)), fs.realpathSync(repo));
  assert.ok(/^\.qa-291-[a-zA-Z0-9]{6}$/.test(scratch) && !fs.lstatSync(root).isSymbolicLink());
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
