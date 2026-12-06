/**
 * scripts/build-apk.mjs
 * Compila o APK Debug usando o Gradle Wrapper dentro de android/.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const androidDir = path.join(process.cwd(), 'android');
if (!fs.existsSync(androidDir)) {
  console.error('❌ Pasta android/ não encontrada. Execute primeiro: npm run android:add');
  process.exit(1);
}

const isWin = process.platform === 'win32';
// Caminho completo: com NoDefaultCurrentDirectoryInExePath ativo, o cmd não acha "gradlew.bat" sozinho
const gradlew = path.join(androidDir, isWin ? 'gradlew.bat' : 'gradlew');

console.log('🔨 Compilando APK Debug via Gradle...');
const res = spawnSync(gradlew, ['assembleDebug'], {
  cwd: androidDir,
  stdio: 'inherit',
  shell: isWin
});

if (res.status !== 0) {
  process.exit(res.status || 1);
}

const apkPath = path.join(androidDir, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
console.log(`\n✅ APK gerado com sucesso em:\n   ${apkPath}`);
