/* eslint-env jest */
import fs from 'node:fs/promises';
import path from 'node:path';

import { executeAsync } from '../utils/process';
import { getTemporaryPath } from './utils';

const projectRoot = getTemporaryPath();
const providerRoot = path.join(projectRoot, 'node_modules', 'eas-build-cache-provider');

beforeAll(async () => {
  await fs.mkdir(path.join(providerRoot, 'build'), { recursive: true });
  await fs.writeFile(
    path.join(projectRoot, 'package.json'),
    JSON.stringify({ name: 'build-cache-provider-test', version: '1.0.0' })
  );
  // Without `expo` installed, `getConfig` needs the SDK version from the app config
  await fs.writeFile(
    path.join(projectRoot, 'app.json'),
    JSON.stringify({ expo: { sdkVersion: '58.0.0' } })
  );
  await fs.writeFile(
    path.join(providerRoot, 'package.json'),
    JSON.stringify({ name: 'eas-build-cache-provider', version: '1.0.0', main: 'build/index.js' })
  );
  await fs.writeFile(
    path.join(providerRoot, 'build', 'index.js'),
    [
      `Object.defineProperty(exports, '__esModule', { value: true });`,
      `exports.default = { resolveBuildCache() {}, uploadBuildCache() {} };`,
    ].join('\n')
  );
});

afterAll(async () => {
  await fs.rm(projectRoot, { recursive: true, force: true });
});

it('loads only the opted-in Hyperbuild package export and uses its fingerprint hook', async () => {
  const dir = path.join(projectRoot, 'node_modules', 'rn-hyperbuild');
  await fs.mkdir(dir);
  await fs.writeFile(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'rn-hyperbuild', exports: { './expo': './provider.cjs' } })
  );
  await fs.writeFile(
    path.join(dir, 'provider.cjs'),
    `module.exports = {
      calculateFingerprintHash: async () => 'dispatch',
      resolveBuildCache: async ({ fingerprintHash }, options) => options.trusted && fingerprintHash,
      uploadBuildCache: async () => null,
    };`
  );
  await fs.mkdir(path.join(projectRoot, 'rn-hyperbuild'));
  await fs.writeFile(
    path.join(projectRoot, 'rn-hyperbuild', 'expo.js'),
    'throw new Error("Project file shadowed the installed plugin");'
  );
  const results = await executeAsync(__dirname, [
    'node',
    '-e',
    `const { resolveBuildCacheProvider, resolveBuildCache } = require('../../build/src/utils/build-cache-providers');
    const projectRoot = process.argv[1];
    const plugin = 'rn-hyperbuild/expo';
    (async () => {
      const disabled = await resolveBuildCacheProvider({ plugin }, projectRoot);
      await resolveBuildCacheProvider({ plugin, options: { trusted: false } }, projectRoot);
      const provider = await resolveBuildCacheProvider({ plugin, options: { trusted: true } }, projectRoot);
      const result = await resolveBuildCache({ projectRoot, platform: 'android', provider, runOptions: {} });
      process.stdout.write(JSON.stringify([disabled === undefined, result]));
    })();`,
    projectRoot,
  ]);
  expect(JSON.parse(results.stdout)).toEqual([true, 'dispatch']);
  expect(results.stderr.match(/rn-hyperbuild\/expo/g)).toHaveLength(1);
  expect(results.stderr).toContain('options.trusted');
});

it('explains how to restore a missing Hyperbuild package export', async () => {
  const root = path.join(projectRoot, 'missing-export');
  const dir = path.join(root, 'node_modules', 'rn-hyperbuild');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify({ exports: {} }));
  const result = await executeAsync(__dirname, [
    'node',
    '-e',
    `const { resolveBuildCacheProvider } = require('../../build/src/utils/build-cache-providers');
    const config = { plugin: 'rn-hyperbuild/expo', options: { trusted: true } };
    resolveBuildCacheProvider(config, process.argv[1]).catch(error => {
      process.stdout.write(JSON.stringify([error.name, error.message]));
    });`,
    root,
  ]);
  const [name, message] = JSON.parse(result.stdout);
  expect(name).toBe('CommandError');
  expect(message).toContain('rn-hyperbuild/expo');
  expect(message).toContain('local tarball');
  expect(message).not.toContain('Require stack');
});

it('loads the `eas` build cache provider from the built CLI', async () => {
  const results = await executeAsync(__dirname, [
    'node',
    '-e',
    `require('../../build/src/utils/build-cache-providers')
      .resolveBuildCacheProvider('eas', process.argv[1])
      .then((provider) => console.log(JSON.stringify({
        resolveBuildCache: typeof provider?.plugin.resolveBuildCache,
        uploadBuildCache: typeof provider?.plugin.uploadBuildCache,
      })));`,
    projectRoot,
  ]);
  expect(JSON.parse(results.stdout.trim())).toEqual({
    resolveBuildCache: 'function',
    uploadBuildCache: 'function',
  });
});
