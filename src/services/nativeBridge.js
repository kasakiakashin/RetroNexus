/**
 * nativeBridge.js
 * Ponte unificada entre o Frontend e o Plugin Nativo Android (Kotlin) via Capacitor.
 * Em navegadores PC (não-nativo), ativa automaticamente o Modo Fallback/Mock
 * com suporte opcional à File System Access API do navegador + biblioteca demo.
 */

import { Capacitor, registerPlugin } from '@capacitor/core';
import { getFileBasename, getFileExtension } from '../utils/romParser.js';
import { storageService } from './storageService.js';

const EmulatorBridgePlugin = registerPlugin('EmulatorBridge');

// Emuladores marcados como "instalados" por padrão na simulação do navegador PC
export const DEFAULT_MOCK_INSTALLED = [
  'com.retroarch.aarch64',
  'com.github.stenzek.duckstation',
  'xyz.aethersx2.custom',
  'org.ppsspp.ppsspp',
  'com.explusalpha.Snes9xPlus',
  'org.mupen64plusae.v3.fzurita',
  'org.dolphinemu.dolphinemu',
  'me.magnum.melonds',
  'org.azahar_emu.azahar',
  'org.sudachi.sudachi_emu',
  'com.flycast.emulator',
  'com.winlator'
];

// Catálogo de ROMs simuladas por console para testar escaneamento no PC sem pasta local
export const DEMO_ROMS_BY_PLATFORM = {
  psx: [
    'Metal Gear Solid (USA) (Disc 1).chd',
    'Castlevania - Symphony of the Night (USA).chd',
    'Crash Bandicoot 3 - Warped (USA).chd',
    'Final Fantasy VII (USA) (Disc 1).chd',
    'Silent Hill (USA).chd'
  ],
  ps2: [
    'God of War II (USA).chd',
    'Shadow of the Colossus (USA) (En,Fr,Es).chd',
    'Devil May Cry 3 - Dante\'s Awakening - Special Edition (USA).iso',
    'Gran Turismo 4 (USA).iso',
    'Persona 4 (USA).chd'
  ],
  psp: [
    'God of War - Chains of Olympus (USA).cso',
    'Crisis Core - Final Fantasy VII (USA).iso',
    'Monster Hunter Freedom Unite (USA).cso',
    'Persona 3 Portable (USA).iso'
  ],
  psvita: [
    'PCSE00120.psvita',
    'PCSE00023.psvita'
  ],
  snes: [
    'Chrono Trigger (USA).sfc',
    'Super Metroid (Japan, USA) (En,Ja).sfc',
    'Super Mario World (USA).sfc',
    'The Legend of Zelda - A Link to the Past (USA).sfc',
    'Donkey Kong Country 2 - Diddy\'s Kong Quest (USA) (Rev 1).sfc'
  ],
  n64: [
    'The Legend of Zelda - Ocarina of Time (USA) (Rev 2).z64',
    'Super Mario 64 (USA).z64',
    'Mario Kart 64 (USA).z64',
    'Star Fox 64 (USA) (Rev 1).z64'
  ],
  gc: [
    'Metroid Prime (USA).rvz',
    'The Legend of Zelda - The Wind Waker (USA).rvz',
    'Super Smash Bros. Melee (USA) (Rev 2).rvz'
  ],
  wii: [
    'Super Mario Galaxy (USA).rvz',
    'Xenoblade Chronicles (USA).rvz'
  ],
  gba: [
    'Metroid Fusion (USA).gba',
    'The Legend of Zelda - The Minish Cap (USA).gba',
    'Pokemon - Emerald Version (USA, Europe).gba',
    'Castlevania - Aria of Sorrow (USA).gba'
  ],
  nds: [
    'Pokemon - HeartGold Version (USA).nds',
    'Chrono Trigger (USA) (En,Fr).nds',
    'New Super Mario Bros. (USA).nds'
  ],
  '3ds': [
    'The Legend of Zelda - A Link Between Worlds (USA).3ds',
    'Metroid - Samus Returns (USA).3ds',
    'Monster Hunter 4 Ultimate (USA).3ds'
  ],
  switch: [
    'Hades [0100535012974000][v0].nsp',
    'Hollow Knight [0100633007D48000][v0].nsp',
    'Celeste [01002B30028F6000][v0].nsp'
  ],
  dreamcast: [
    'Sonic Adventure 2 (USA) (En,Ja,Fr,De,Es).chd',
    'Soulcalibur (USA).chd',
    'Jet Grind Radio (USA).chd'
  ],
  saturn: [
    'Panzer Dragoon Saga (USA) (Disc 1).chd',
    'Nights into Dreams... (USA).chd'
  ],
  pc: [
    'Fallout New Vegas.desktop',
    'Cuphead.desktop'
  ],
  rpgmaker: [
    'Pokemon Reborn.rpgproject'
  ]
};

// Apps Android simulados no navegador PC (sem ícone: a UI usa a capa procedural)
export const DEMO_ANDROID_APPS = [
  { packageName: 'com.mojang.minecraftpe', label: 'Minecraft', isGame: true },
  { packageName: 'com.miHoYo.GenshinImpact', label: 'Genshin Impact', isGame: true },
  { packageName: 'com.supercell.brawlstars', label: 'Brawl Stars', isGame: true },
  { packageName: 'com.innersloth.spacemafia', label: 'Among Us', isGame: true },
  { packageName: 'com.android.settings', label: 'Configurações', isGame: false, isSystem: true },
  { packageName: 'com.android.vending', label: 'Play Store', isGame: false, isSystem: true },
  { packageName: 'com.android.chrome', label: 'Chrome', isGame: false, isSystem: true },
  { packageName: 'com.google.android.youtube', label: 'YouTube', isGame: false },
  { packageName: 'com.discord', label: 'Discord', isGame: false }
];

// Subpastas simuladas para a configuração automática no navegador (nomes no padrão ES-DE + extras)
const DEMO_ROOT_SUBFOLDERS = ['psx', 'ps2', 'psp', 'snes', 'n64', 'gba', 'nds', 'n3ds', 'dreamcast', 'switch', 'windows', 'BIOS', 'saves'];

// Mantém handles de diretórios selecionados no navegador durante a sessão
const browserDirHandles = new Map();

export function isNativeAndroid() {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

/**
 * Monta o payload completo da Intent (usado tanto no envio ao Kotlin quanto no preview do modo PC).
 */
export function buildLaunchIntentPayload(game, emulator) {
  const romUri = game.uri || `content://com.android.externalstorage.documents/tree/primary%3AROMs/document/primary%3AROMs%2F${game.platformId}%2F${encodeURIComponent(game.fileName)}`;
  const romPath = game.path || `/storage/emulated/0/ROMs/${game.platformId}/${game.fileName}`;
  const romBasename = getFileBasename(game.fileName);
  const romDir = romPath.includes('/') ? romPath.slice(0, romPath.lastIndexOf('/')) : '/storage/emulated/0/ROMs';
  const coreName = (game.coreOverride || emulator.cores?.[game.platformId] || '').trim();
  const corePath = coreName
    ? `/data/data/${emulator.packageName}/cores/${coreName}`
    : '';

  const vars = {
    '{rom_uri}': romUri,
    '{rom_path}': romPath,
    '{rom_name}': game.fileName,
    '{rom_basename}': romBasename,
    '{rom_dir}': romDir,
    '{package}': emulator.packageName,
    '{core}': coreName,
    '{core_path}': corePath
  };

  const interpolate = (str) => {
    if (!str) return '';
    let result = String(str);
    for (const [k, v] of Object.entries(vars)) {
      result = result.split(k).join(v);
    }
    return result;
  };

  const romValue = emulator.romFormat === 'path' ? romPath : romUri;
  const extras = [];

  if (emulator.romMode === 'extra' && emulator.romExtraKey) {
    extras.push({
      key: emulator.romExtraKey,
      type: emulator.romExtraType || 'string',
      value: emulator.romExtraType === 'stringArray' ? [romValue] : romValue
    });
  }

  if (emulator.extraArgs) {
    const lines = emulator.extraArgs
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'));

    for (const line of lines) {
      const eqIdx = line.indexOf('=');
      if (eqIdx <= 0) continue;
      const rawKey = line.slice(0, eqIdx).trim();
      const rawVal = interpolate(line.slice(eqIdx + 1).trim());

      // Suporte a tipagem explícita: CHAVE:int=1, CHAVE:bool=true, CHAVE:array=a,b, CHAVE:uri=content://...
      let key = rawKey;
      let type = 'string';
      if (rawKey.includes(':')) {
        const parts = rawKey.split(':');
        key = parts[0].trim();
        const hint = parts[1].trim().toLowerCase();
        if (['int', 'bool', 'boolean', 'array', 'stringarray', 'uri'].includes(hint)) {
          type = hint === 'boolean' ? 'bool' : hint === 'array' ? 'stringArray' : hint;
        }
      }

      if (type === 'stringArray') {
        extras.push({ key, type, value: rawVal.split(',').map((s) => s.trim()).filter(Boolean) });
      } else if (type === 'int') {
        extras.push({ key, type, value: Number.parseInt(rawVal, 10) || 0 });
      } else if (type === 'bool') {
        extras.push({ key, type, value: rawVal === 'true' || rawVal === '1' });
      } else {
        extras.push({ key, type, value: rawVal });
      }
    }
  }

  return {
    packageName: emulator.packageName,
    activity: emulator.activity || '',
    action: emulator.action || 'android.intent.action.VIEW',
    category: emulator.category || '',
    mimeType: emulator.mimeType || '',
    dataUri: emulator.romMode === 'data' ? romValue : '',
    romUri,
    flags: Array.isArray(emulator.flags) ? emulator.flags : ['NEW_TASK', 'CLEAR_TOP'],
    extras
  };
}

export const nativeBridge = {
  isNative() {
    return isNativeAndroid();
  },

  /**
   * Verifica quais pacotes de emuladores estão instalados.
   * Retorna mapa: { [packageName]: { installed: boolean, versionName?: string } }
   */
  async checkInstalledPackages(packageNames) {
    const unique = [...new Set(packageNames.filter(Boolean))];
    if (isNativeAndroid()) {
      const res = await EmulatorBridgePlugin.checkInstalledPackages({ packages: unique });
      return res.results || {};
    }

    const mockSet = new Set(storageService.loadMockInstalled(DEFAULT_MOCK_INSTALLED));
    const results = {};
    for (const pkg of unique) {
      results[pkg] = {
        installed: mockSet.has(pkg),
        versionName: mockSet.has(pkg) ? 'simulado-1.0' : ''
      };
    }
    return results;
  },

  /**
   * Seleciona uma pasta de ROMs.
   * Android: SAF ACTION_OPEN_DOCUMENT_TREE.
   * Browser PC: File System Access API (se disponível) ou pasta virtual simulada.
   */
  async pickRomDirectory(platformId, platformName) {
    if (isNativeAndroid()) {
      return await EmulatorBridgePlugin.pickRomDirectory();
    }

    // No navegador PC, tenta abrir o seletor nativo de pastas (Chrome/Edge)
    if (typeof window.showDirectoryPicker === 'function') {
      try {
        const dirHandle = await window.showDirectoryPicker({ mode: 'read' });
        const key = `browser-dir://${platformId}/${dirHandle.name}`;
        browserDirHandles.set(key, dirHandle);
        return {
          treeUri: key,
          displayName: dirHandle.name,
          source: 'browser-fs'
        };
      } catch (err) {
        if (err?.name === 'AbortError') {
          return { cancelled: true };
        }
      }
    }

    // Fallback instantâneo para simulação completa em qualquer navegador
    return {
      treeUri: `mock://roms/${platformId}`,
      displayName: platformId === 'root' ? '/ROMs (Simulado)' : `/ROMs/${platformName || platformId} (Simulado)`,
      source: 'mock'
    };
  },

  /**
   * Lista as subpastas diretas de uma pasta raiz já escolhida (configuração automática).
   * Retorna [{ name, treeUri, rootDocId }] prontos para scanRomDirectory.
   */
  async listSubfolders(root) {
    if (isNativeAndroid()) {
      const res = await EmulatorBridgePlugin.listSubfolders({ treeUri: root.treeUri });
      return (res.folders || []).map((f) => ({ name: f.name, treeUri: root.treeUri, rootDocId: f.documentId }));
    }

    if (root.treeUri?.startsWith('browser-dir://') && browserDirHandles.has(root.treeUri)) {
      const rootHandle = browserDirHandles.get(root.treeUri);
      const folders = [];
      for await (const [name, entry] of rootHandle.entries()) {
        if (entry.kind !== 'directory' || name.startsWith('.')) continue;
        const key = `${root.treeUri}/${encodeURIComponent(name)}`;
        browserDirHandles.set(key, entry);
        folders.push({ name, treeUri: key, rootDocId: '' });
      }
      return folders;
    }

    // Simulação: estrutura de pastas no padrão ES-DE
    return DEMO_ROOT_SUBFOLDERS.map((name) => ({ name, treeUri: `mock://roms/${name}`, rootDocId: '' }));
  },

  /**
   * Lista os apps Android com ícone no launcher. Sem includeIcons a chamada é rápida
   * (usada para detectar instalações/desinstalações ao voltar para o app).
   */
  async listInstalledApps({ includeIcons = true } = {}) {
    if (isNativeAndroid()) {
      const res = await EmulatorBridgePlugin.listInstalledApps({ includeIcons, iconSize: 96 });
      return res.apps || [];
    }
    return DEMO_ANDROID_APPS.map((a, idx) => ({
      ...a,
      activity: '',
      isSystem: Boolean(a.isSystem),
      installTime: Date.now() - idx * 86400000,
      iconUrl: ''
    }));
  },

  async launchApp(game) {
    const payload = {
      packageName: game.packageName,
      activity: game.activity || '',
      action: 'android.intent.action.MAIN',
      category: 'android.intent.category.LAUNCHER',
      mimeType: '',
      dataUri: '',
      romUri: '',
      flags: ['NEW_TASK', 'RESET_TASK_IF_NEEDED'],
      extras: []
    };
    if (isNativeAndroid()) {
      const res = await EmulatorBridgePlugin.launchApp({ packageName: game.packageName, activity: game.activity || '' });
      return { simulated: false, payload, nativeResult: res };
    }
    return { simulated: true, payload };
  },

  async setImmersive(enabled) {
    if (!isNativeAndroid()) return;
    try {
      await EmulatorBridgePlugin.setImmersive({ enabled: Boolean(enabled) });
    } catch (err) {
      console.warn('[Tela cheia] não aplicada:', err);
    }
  },

  async openAppSettings(packageName) {
    if (isNativeAndroid()) {
      await EmulatorBridgePlugin.openAppSettings({ packageName });
      return true;
    }
    return false;
  },

  // Escaneia a pasta escolhida filtrando pelas extensões do console
  async scanRomDirectory({ treeUri, rootDocId = '', platformId, extensions = [], recursive = true }) {
    const normExts = extensions.map((e) => (e.startsWith('.') ? e.toLowerCase() : `.${e.toLowerCase()}`));

    if (isNativeAndroid()) {
      const res = await EmulatorBridgePlugin.scanRomDirectory({
        treeUri,
        rootDocId,
        extensions: normExts,
        recursive
      });
      return res.files || [];
    }

    // Pasta real do PC escolhida antes de recarregar a página: o handle não sobrevive ao reload.
    // Sem este erro, o fallback abaixo trocaria a biblioteca real pelos jogos de demonstração.
    if (treeUri && treeUri.startsWith('browser-dir://') && !browserDirHandles.has(treeUri)) {
      throw new Error('O acesso à pasta expirou ao recarregar a página. Escolha a pasta de novo em Configurações › Consoles.');
    }

    // Se o usuário selecionou uma pasta real no PC via File System Access API
    if (treeUri && treeUri.startsWith('browser-dir://') && browserDirHandles.has(treeUri)) {
      const rootHandle = browserDirHandles.get(treeUri);
      const found = [];

      const walk = async (handle, relPath, depth) => {
        if (depth > 3) return;
        for await (const [name, entry] of handle.entries()) {
          if (name.startsWith('.')) continue;
          if (entry.kind === 'file') {
            const ext = getFileExtension(name);
            if (normExts.length === 0 || normExts.includes(ext)) {
              const fileObj = await entry.getFile();
              found.push({
                fileName: name,
                uri: `${treeUri}/${relPath ? `${relPath}/` : ''}${encodeURIComponent(name)}`,
                path: `/storage/emulated/0/ROMs/${platformId}/${relPath ? `${relPath}/` : ''}${name}`,
                size: fileObj.size,
                lastModified: fileObj.lastModified
              });
            }
          } else if (entry.kind === 'directory' && recursive) {
            await walk(entry, relPath ? `${relPath}/${name}` : name, depth + 1);
          }
        }
      };

      await walk(rootHandle, '', 0);
      return found;
    }

    // Fallback: arquivos simulados da plataforma
    const mockNames = DEMO_ROMS_BY_PLATFORM[platformId] || [];
    return mockNames
      .filter((name) => normExts.length === 0 || normExts.includes(getFileExtension(name)))
      .map((name, idx) => ({
        fileName: name,
        uri: `content://com.android.externalstorage.documents/tree/primary%3AROMs%2F${platformId}/document/primary%3AROMs%2F${platformId}%2F${encodeURIComponent(name)}`,
        path: `/storage/emulated/0/ROMs/${platformId}/${name}`,
        size: (128 + idx * 95) * 1024 * 1024,
        lastModified: Date.now() - idx * 86400000
      }));
  },

  /**
   * Dispara a Intent nativa no Android ou retorna o payload simulado no PC.
   */
  async launchGame(game, emulator) {
    const payload = buildLaunchIntentPayload(game, emulator);

    if (isNativeAndroid()) {
      const res = await EmulatorBridgePlugin.launchGame(payload);
      return { simulated: false, payload, nativeResult: res };
    }

    // Simulação no navegador PC
    return {
      simulated: true,
      payload
    };
  },

  /**
   * Salva um arquivo de texto escolhido pelo usuário.
   * Android: ACTION_CREATE_DOCUMENT (o WebView ignora <a download> com blob).
   * Navegador: download comum. Retorna false se o usuário cancelar.
   */
  async saveTextFile(fileName, content, mimeType = 'text/plain') {
    if (isNativeAndroid()) {
      const res = await EmulatorBridgePlugin.saveTextFile({ fileName, content, mimeType });
      return !res?.cancelled;
    }
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  },

  /**
   * Seleciona imagem local para capa customizada (redimensionada para economizar espaço no IndexedDB).
   */
  async pickImageFile({ maxDimension = 600 } = {}) {
    if (isNativeAndroid()) {
      const res = await EmulatorBridgePlugin.pickImageFile({ maxDimension });
      if (res?.cancelled || !res?.dataUrl) return null;
      return res.dataUrl;
    }

    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/*';
      input.onchange = () => {
        const file = input.files?.[0];
        if (!file) return resolve(null);
        const reader = new FileReader();
        reader.onload = () => resizeDataUrl(reader.result, maxDimension).then(resolve).catch(() => resolve(reader.result));
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(file);
      };
      input.click();
    });
  }
};

function resizeDataUrl(dataUrl, maxDimension = 600) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxDimension / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL('image/webp', 0.85));
    };
    img.onerror = reject;
    img.src = dataUrl;
  });
}
