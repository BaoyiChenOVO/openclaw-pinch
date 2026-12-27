import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const androidDir = path.join(root, 'android');
const distApkDir = path.join(root, 'dist-apk');
const builtApk = path.join(androidDir, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
const targetApk = path.join(distApkDir, 'CCA-debug.apk');

function run(cmd, args, cwd = root) {
  const res = spawnSync(cmd, args, {
    cwd,
    stdio: 'inherit',
    env: process.env,
    shell: process.platform === 'win32',
  });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

console.log('[build-apk] Running npm run cap:sync...');
run('npm', ['run', 'cap:sync']);

const gradleBin =
  (process.env.GRADLE_BIN && fs.existsSync(process.env.GRADLE_BIN) && process.env.GRADLE_BIN) ||
  (process.platform === 'win32' ? 'gradlew.bat' : './gradlew');

const gradleArgs = ['assembleDebug'];
const proxyHost = String(process.env.GRADLE_PROXY_HOST || '').trim();
const proxyPort = String(process.env.GRADLE_PROXY_PORT || '').trim();
if (proxyHost && proxyPort) {
  gradleArgs.push(
    `-Dhttp.proxyHost=${proxyHost}`,
    `-Dhttp.proxyPort=${proxyPort}`,
    `-Dhttps.proxyHost=${proxyHost}`,
    `-Dhttps.proxyPort=${proxyPort}`,
  );
}

console.log(`[build-apk] Running ${gradleBin} ${gradleArgs.join(' ')}...`);
run(gradleBin, gradleArgs, androidDir);

if (!fs.existsSync(builtApk)) {
  console.error('[build-apk] Expected APK not found:', builtApk);
  process.exit(1);
}

fs.mkdirSync(distApkDir, { recursive: true });
fs.copyFileSync(builtApk, targetApk);
console.log('[build-apk] Copied APK to', targetApk);

run(process.execPath, [path.join(root, 'scripts', 'release-meta.mjs')]);
