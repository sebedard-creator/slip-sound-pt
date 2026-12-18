// Inspect the actual DMG payload and run its app with an isolated, empty profile.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const asar = require('@electron/asar');
const { version: expected, productName } = require('../../package.json');

const personalNames = new Set(['prefs.json', 'processing-presets.json', 'mcp-connection.json', '.env', '.npmrc']);
const personalFolders = new Set(['profile', 'profiles', 'catalogs', 'cache', 'audio files', 'drag exports']);
const personalExtensions = /\.(?:sqlite(?:-wal|-shm)?|db(?:-wal|-shm)?|wav|bwf|aiff?|flac|mp3|m4a|ogg|ptx|ptf|log|pem|key|p12|pfx)$/i;
const applicationResources = new Set(['resources/icon.png', 'resources/similarity-NOTICE.txt', 'resources/time-stretch-NOTICE.txt']);

function checkPersonalPath(name) {
  const parts = name.replaceAll('\\', '/').toLowerCase().split('/');
  assert(!parts.some(part => personalNames.has(part) || personalFolders.has(part)), `Personal state in package: ${name}`);
  assert(!personalExtensions.test(name), `Personal data or signing material in package: ${name}`);
}

function inspectPayload(mount) {
  const allowedVolumeEntries = new Set([`${productName}.app`, 'Applications', '.DS_Store', '.Trashes', '.fseventsd', '.Spotlight-V100']);
  for (const name of fs.readdirSync(mount)) assert(allowedVolumeEntries.has(name), `Unexpected DMG entry: ${name}`);
  assert.equal(fs.readlinkSync(path.join(mount, 'Applications')), '/Applications');
  const app = path.join(mount, `${productName}.app`);
  const resources = path.join(app, 'Contents', 'Resources');
  const archive = path.join(resources, 'app.asar');
  const metadata = JSON.parse(asar.extractFile(archive, 'package.json').toString());
  assert.equal(metadata.version, expected, 'Packaged version must match the release source');
  assert.equal(metadata.productName, productName, 'Packaged name must match the release source');
  const entries = asar.listPackage(archive).map(name => name.replaceAll('\\', '/').replace(/^\/+/, ''));
  for (const name of entries) {
    assert(['out', 'resources', 'node_modules', 'package.json'].includes(name.split('/')[0]), `Unexpected archive root: ${name}`);
    if (name.startsWith('node_modules/')) continue; // Third-party files come from npm ci, never a developer profile.
    checkPersonalPath(name);
    if (asar.statFile(archive, name.split('/').join(path.sep)).files) continue;
    if (name.startsWith('out/')) assert(/\.(?:js|css|html|png|svg|woff2)$/.test(name), `Unexpected compiled asset: ${name}`);
    if (name.startsWith('resources/')) assert(applicationResources.has(name), `Unexpected application resource: ${name}`);
  }
  function scan(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      checkPersonalPath(path.relative(resources, file));
      if (entry.isDirectory()) scan(file);
    }
  }
  scan(resources);
  return { app, archiveEntries: entries.length };
}

async function emptyProfile(app) {
  const temporaryRoot = fs.realpathSync(os.tmpdir());
  const profile = fs.mkdtempSync(path.join(temporaryRoot, 'slip-sound-release-profile-'));
  const executable = path.join(app, 'Contents', 'MacOS', productName);
  const environment = { ...process.env };
  delete environment.ELECTRON_RUN_AS_NODE;
  const child = spawn(executable, [`--user-data-dir=${profile}`, '--remote-debugging-port=0', '--disable-gpu'], {
    env: environment, stdio: ['ignore', 'ignore', 'pipe']
  });
  let stderr = '';
  let debuggerURL;
  let ended = false;
  let spawnError;
  const exited = new Promise(resolve => child.once('exit', () => { ended = true; resolve(); }));
  child.on('error', error => { spawnError = error; ended = true; });
  child.stderr.on('data', chunk => {
    stderr = (stderr + chunk).slice(-16000);
    debuggerURL = /DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/[^\s]+)/.exec(stderr)?.[1];
  });
  let socket;
  try {
    const deadline = Date.now() + 45000;
    let target;
    while (Date.now() < deadline) {
      if (spawnError) throw spawnError;
      assert(!ended, `The clean application exited before verification: ${stderr}`);
      if (debuggerURL) {
        const address = new URL(debuggerURL);
        const response = await fetch(`http://${address.host}/json/list`);
        const targets = await response.json();
        target = targets.find(item => item.type === 'page' && item.url.startsWith('file:'));
        if (target) break;
      }
      await delay(150);
    }
    assert(target, `The application did not expose its renderer: ${stderr}`);
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await Promise.race([once(socket, 'open'), delay(15000).then(() => { throw new Error('Renderer connection timed out'); })]);
    let nextID = 0;
    const pending = new Map();
    socket.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      if (!message.id || !pending.has(message.id)) return;
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
    });
    function evaluate(expression) {
      const id = ++nextID;
      return Promise.race([
        new Promise((resolve, reject) => {
          pending.set(id, { resolve, reject });
          socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
        }),
        delay(15000).then(() => { throw new Error('Timed out reading the clean profile'); })
      ]);
    }
    let result;
    while (Date.now() < deadline) {
      const ready = await evaluate('typeof window.api === "object"');
      if (ready.result?.value) {
        result = await evaluate(`(async () => {
          const [recent, current, mcp] = await Promise.all([
            window.api.getRecentFolders(), window.api.getCurrentFolder(),
            window.api.getMcpStatus()
          ]);
          return { projectsApiPresent: typeof window.api.listProjects !== 'undefined', recentLibraries: recent.length,
            openLibrary: current !== null,
            mcpEnabled: mcp.enabled, mcpRunning: mcp.running };
        })()`);
        break;
      }
      await delay(150);
    }
    assert(result && !result.exceptionDetails, 'Could not inspect the empty profile');
    const state = result.result.value;
    assert.deepEqual(state, { projectsApiPresent: false, recentLibraries: 0, openLibrary: false, mcpEnabled: false, mcpRunning: false });
    return state;
  } finally {
    socket?.close();
    if (!ended && child.pid) {
      child.kill('SIGTERM');
      await Promise.race([exited, delay(5000)]);
      if (!ended) {
        child.kill('SIGKILL');
        await Promise.race([exited, delay(5000)]);
      }
      assert(ended, 'The verification process did not stop');
    }
    assert.equal(path.dirname(fs.realpathSync(profile)), temporaryRoot);
    assert(path.basename(profile).startsWith('slip-sound-release-profile-'));
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

module.exports = { inspectPayload, checkPersonalPath };

if (require.main === module) (async () => {
  assert.equal(process.platform, 'darwin', 'Run release verification on the Mac');
  const { app, archiveEntries } = inspectPayload(path.resolve(process.argv[2]));
  const freshProfile = await emptyProfile(app);
  console.log(JSON.stringify({ version: expected, architecture: process.arch, payloadChecked: true,
    personalDataBundled: false, archiveEntries, freshProfile }, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
