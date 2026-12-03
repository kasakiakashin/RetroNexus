/**
 * scripts/setup-android.mjs
 * Automatiza a integração do Plugin Nativo Kotlin (EmulatorBridgePlugin.kt),
 * MainActivity.kt, dependência androidx.documentfile, suporte Kotlin no Gradle
 * e AndroidManifest.xml (com <queries> para Android 11+) após `npx cap add android`.
 */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const ANDROID_DIR = path.join(ROOT, 'android');
const APP_DIR = path.join(ANDROID_DIR, 'app');
const JAVA_PKG_DIR = path.join(APP_DIR, 'src', 'main', 'java', 'com', 'retronexus', 'launcher');
const PLUGINS_DIR = path.join(JAVA_PKG_DIR, 'plugins');

if (!fs.existsSync(ANDROID_DIR)) {
  console.error('❌ Pasta android/ não encontrada. Execute primeiro: npx cap add android');
  process.exit(1);
}

// 1. Copia EmulatorBridgePlugin.kt e MainActivity.kt (removendo MainActivity.java padrão se existir)
fs.mkdirSync(PLUGINS_DIR, { recursive: true });
fs.copyFileSync(
  path.join(ROOT, 'native', 'android', 'EmulatorBridgePlugin.kt'),
  path.join(PLUGINS_DIR, 'EmulatorBridgePlugin.kt')
);
fs.copyFileSync(
  path.join(ROOT, 'native', 'android', 'MainActivity.kt'),
  path.join(JAVA_PKG_DIR, 'MainActivity.kt')
);

const oldJavaMain = path.join(JAVA_PKG_DIR, 'MainActivity.java');
if (fs.existsSync(oldJavaMain)) {
  fs.unlinkSync(oldJavaMain);
}
console.log('✔ Plugin Kotlin EmulatorBridgePlugin.kt e MainActivity.kt instalados.');

// 2. Copia AndroidManifest.xml com <queries> para Android 11+
fs.copyFileSync(
  path.join(ROOT, 'native', 'android', 'AndroidManifest.xml'),
  path.join(APP_DIR, 'src', 'main', 'AndroidManifest.xml')
);
console.log('✔ AndroidManifest.xml atualizado com tags <queries> para Android 11+.');

// 3. Habilita plugin Kotlin no android/build.gradle raiz
const rootGradlePath = path.join(ANDROID_DIR, 'build.gradle');
if (fs.existsSync(rootGradlePath)) {
  let rootGradle = fs.readFileSync(rootGradlePath, 'utf8');
  if (!rootGradle.includes('kotlin-gradle-plugin')) {
    rootGradle = rootGradle.replace(
      /dependencies\s*\{/,
      `dependencies {\n        classpath "org.jetbrains.kotlin:kotlin-gradle-plugin:2.0.21"`
    );
    fs.writeFileSync(rootGradlePath, rootGradle, 'utf8');
    console.log('✔ kotlin-gradle-plugin adicionado em android/build.gradle.');
  }
}

// 4. Habilita plugin Kotlin + androidx.documentfile em android/app/build.gradle
const appGradlePath = path.join(APP_DIR, 'build.gradle');
if (fs.existsSync(appGradlePath)) {
  let appGradle = fs.readFileSync(appGradlePath, 'utf8');

  if (!appGradle.includes('kotlin-android') && !appGradle.includes('org.jetbrains.kotlin.android')) {
    appGradle = appGradle.replace(
      /apply plugin:\s*['"]com\.android\.application['"]/,
      `apply plugin: 'com.android.application'\napply plugin: 'org.jetbrains.kotlin.android'`
    );
  }

  if (!appGradle.includes('kotlinOptions')) {
    appGradle = appGradle.replace(
      /android\s*\{/,
      `android {\n    kotlinOptions {\n        jvmTarget = "21"\n    }`
    );
  }

  if (!appGradle.includes('androidx.documentfile:documentfile')) {
    appGradle = appGradle.replace(
      /dependencies\s*\{/,
      `dependencies {\n    implementation "androidx.documentfile:documentfile:1.0.1"`
    );
  }

  fs.writeFileSync(appGradlePath, appGradle, 'utf8');
  console.log('✔ android/app/build.gradle configurado com Kotlin e androidx.documentfile.');
}

console.log('\n🎉 Projeto Android pronto! Agora rode: npm run android:sync');
