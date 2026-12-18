const test = require('node:test');
const { mock } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const asar = require('@electron/asar');
const { inspectPayload, checkPersonalPath } = require('./verify-release.cjs');
const { version, productName } = require('../../package.json');

async function imageFixture(callback) {
  const temporaryRoot = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(temporaryRoot, 'slip-release-test-'));
  let readlinkMock;
  try {
    const mount = path.join(root, 'image');
    const resources = path.join(mount, `${productName}.app`, 'Contents', 'Resources');
    fs.mkdirSync(resources, { recursive: true });
    const applications = path.join(mount, 'Applications');
    if (process.platform === 'win32') {
      // Model a macOS absolute symlink without creating a Windows junction outside the fixture.
      fs.writeFileSync(applications, 'Applications symlink fixture');
      const readlink = fs.readlinkSync;
      readlinkMock = mock.method(fs, 'readlinkSync', (file, options) =>
        file === applications ? '/Applications' : readlink(file, options));
    } else fs.symlinkSync('/Applications', applications, 'dir');
    const stage = path.join(root, 'stage');
    fs.mkdirSync(path.join(stage, 'out', 'main'), { recursive: true });
    fs.mkdirSync(path.join(stage, 'resources'));
    fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify({ version, productName }));
    fs.writeFileSync(path.join(stage, 'out', 'main', 'index.js'), 'module.exports = {}');
    fs.writeFileSync(path.join(stage, 'resources', 'icon.png'), 'icon fixture');
    await callback({ mount, resources, stage });
  } finally {
    readlinkMock?.mock.restore();
    assert.equal(path.dirname(fs.realpathSync(root)), temporaryRoot);
    assert(path.basename(root).startsWith('slip-release-test-'));
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('rejects personal state, media, databases and credentials', () => {
  for (const name of ['prefs.json', 'processing-presets.json', 'mcp-connection.json', '.env',
    'catalogs/library.sqlite', 'out/private.wav', 'private.p12', 'profile/state.json']) {
    assert.throws(() => checkPersonalPath(name), undefined, name);
  }
});

test('accepts only compiled application roots in a clean image', async () => {
  await imageFixture(async ({ mount, resources, stage }) => {
    await asar.createPackage(stage, path.join(resources, 'app.asar'));
    assert(inspectPayload(mount).archiveEntries > 0);
  });
});

test('refuses a personal preferences file in the actual application archive', async () => {
  await imageFixture(async ({ mount, resources, stage }) => {
    fs.writeFileSync(path.join(stage, 'prefs.json'), '{"projects":["private"]}');
    await asar.createPackage(stage, path.join(resources, 'app.asar'));
    assert.throws(() => inspectPayload(mount), /Unexpected archive root/);
  });
});

test('accepts the bundled CLAP license notice', async () => {
  await imageFixture(async ({ mount, resources, stage }) => {
    fs.writeFileSync(path.join(stage, 'resources', 'similarity-NOTICE.txt'), 'CLAP model and runtime license notices');
    fs.writeFileSync(path.join(stage, 'resources', 'time-stretch-NOTICE.txt'), 'Signalsmith Stretch MIT license notices');
    await asar.createPackage(stage, path.join(resources, 'app.asar'));
    assert(inspectPayload(mount).archiveEntries > 0);
  });
});

test('refuses arbitrary resources even when the CLAP notice is allowed', async () => {
  await imageFixture(async ({ mount, resources, stage }) => {
    fs.writeFileSync(path.join(stage, 'resources', 'private-notes.txt'), 'Not an application resource');
    await asar.createPackage(stage, path.join(resources, 'app.asar'));
    assert.throws(() => inspectPayload(mount), /Unexpected application resource/);
  });
});

test('refuses stale branding in an otherwise clean application archive', async () => {
  await imageFixture(async ({ mount, resources, stage }) => {
    fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify({ version, productName: 'Slip Sound Beta' }));
    await asar.createPackage(stage, path.join(resources, 'app.asar'));
    assert.throws(() => inspectPayload(mount), /Packaged name/);
  });
});

test('refuses personal catalogs outside the application archive', async () => {
  await imageFixture(async ({ mount, resources, stage }) => {
    await asar.createPackage(stage, path.join(resources, 'app.asar'));
    fs.writeFileSync(path.join(resources, 'private.sqlite'), 'private');
    assert.throws(() => inspectPayload(mount), /Personal data/);
  });
});
