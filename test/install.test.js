import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp, mkdir, writeFile, readFile, readdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import test from 'node:test';

const run = promisify(execFile);
const uuid = 'codex-local-status-bar@vdeng-ai.github.io';

async function fixture(t, overrides = {}) {
  const root = await mkdtemp(join(tmpdir(), 'codex-install-test-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const bin = join(root, 'bin');
  const extensions = join(root, 'data/gnome-shell/extensions');
  const dest = join(extensions, uuid);
  const log = join(root, 'commands');
  await mkdir(bin);
  await mkdir(dest, {recursive: true});
  await writeFile(join(dest, 'previous-version'), 'preserve me');
  await writeFile(log, '');
  await writeFile(join(bin, 'gnome-extensions'), `#!/bin/bash
printf '%s\\n' "$*" >> "$INSTALL_TEST_LOG"
case "$1" in
  info) [[ "$2" == '${uuid}' && "$INSTALL_TEST_REGISTERED" == 1 ]] ;;
  disable) [[ "$INSTALL_TEST_DISABLE_FAIL" != 1 ]] ;;
  *) exit 99 ;;
esac
`, {mode: 0o700});
  await writeFile(join(bin, 'glib-compile-schemas'), `#!/bin/bash
if [[ "$INSTALL_TEST_COMPILE_FAIL" == 1 ]]; then exit 1; fi
exec /usr/bin/glib-compile-schemas "$@"
`, {mode: 0o700});
  await writeFile(join(bin, 'mv'), `#!/bin/bash
if [[ "$INSTALL_TEST_MOVE_FAIL" == 1 && "$1" == */.codex-local-status-bar.* ]]; then exit 1; fi
exec /usr/bin/mv "$@"
`, {mode: 0o700});
  return {dest, extensions, log, env: {...process.env, PATH: `${bin}:${process.env.PATH}`,
    XDG_DATA_HOME: join(root, 'data'), INSTALL_TEST_LOG: log,
    INSTALL_TEST_REGISTERED: '1', INSTALL_TEST_DISABLE_FAIL: '0',
    INSTALL_TEST_COMPILE_FAIL: '0', INSTALL_TEST_MOVE_FAIL: '0', ...overrides}};
}

async function install(fixture) {
  return run('bash', [new URL('../install.sh', import.meta.url).pathname], {env: fixture.env});
}

test('installer stages modules, disables the old extension and requires a fresh login', async t => {
  const f = await fixture(t);
  const {stdout} = await install(f);
  assert.match(stdout, /log out and back in/);
  assert.match(stdout, /left disabled/);
  assert.match(await readFile(join(f.dest, 'lib/session-worker-reader.js'), 'utf8'), /MAX_RESPONSE_BYTES/);
  assert.deepEqual((await readdir(join(f.dest, 'icons'))).sort(), ['agy.svg', 'codex.svg', 'quota-mark.svg']);
  assert.ok((await readdir(join(f.dest, 'schemas'))).includes('gschemas.compiled'));
  const calls = await readFile(f.log, 'utf8');
  assert.match(calls, new RegExp(`^disable ${uuid}$`, 'm'));
  assert.doesNotMatch(calls, /^enable /m);
  assert.deepEqual(await readdir(f.extensions), [uuid]);
});

for (const [name, overrides, expectedDisable] of [
  ['schema preparation fails', {INSTALL_TEST_COMPILE_FAIL: '1'}, false],
  ['old extension cannot be stopped', {INSTALL_TEST_DISABLE_FAIL: '1'}, true],
  ['installed extension cannot be contacted', {INSTALL_TEST_REGISTERED: '0'}, false],
  ['final directory replacement fails', {INSTALL_TEST_MOVE_FAIL: '1'}, true],
]) {
  test(`installer preserves the previous version when ${name}`, async t => {
    const f = await fixture(t, overrides);
    await assert.rejects(install(f));
    assert.equal(await readFile(join(f.dest, 'previous-version'), 'utf8'), 'preserve me');
    const calls = await readFile(f.log, 'utf8');
    assert.equal(/^disable /m.test(calls), expectedDisable);
    assert.deepEqual(await readdir(f.extensions), [uuid]);
  });
}

test('first installation stages successfully without requiring a registered extension', async t => {
  const f = await fixture(t, {INSTALL_TEST_REGISTERED: '0'});
  await rm(f.dest, {recursive: true});
  await install(f);
  assert.ok((await readdir(f.dest)).includes('extension.js'));
  assert.doesNotMatch(await readFile(f.log, 'utf8'), /^(enable|disable) /m);
});
