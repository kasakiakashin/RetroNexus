/**
 * storageService.js
 * Persistência híbrida:
 * - localStorage: configurações rápidas, emuladores, pastas por console, preferências.
 * - IndexedDB ("RetroNexusDB"): biblioteca de ROMs, histórico recente e blobs/DataURLs de capas.
 */

const LS_KEYS = {
  EMULATORS: 'retronexus_emulators_v1',
  FOLDERS: 'retronexus_folders_v1',
  SETTINGS: 'retronexus_settings_v1',
  MOCK_INSTALLED: 'retronexus_mock_installed_v1',
  ART_MISSES: 'retronexus_art_misses_v1'
};

const DB_NAME = 'RetroNexusDB';
const DB_VERSION = 1;
const STORE_GAMES = 'games';
const STORE_ARTWORK = 'artwork';

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (event) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains(STORE_GAMES)) {
        const store = db.createObjectStore(STORE_GAMES, { keyPath: 'id' });
        store.createIndex('platformId', 'platformId', { unique: false });
        store.createIndex('lastPlayed', 'lastPlayed', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_ARTWORK)) {
        db.createObjectStore(STORE_ARTWORK, { keyPath: 'gameId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function readLocalJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeLocalJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (err) {
    console.warn('[Storage] Falha ao gravar localStorage:', err);
  }
}

export const DEFAULT_SETTINGS = {
  soundEnabled: true,
  virtualPadEnabled: false,
  immersiveMode: true,
  collections: [],
  homeLayout: { order: [], hidden: [] },
  raUser: "",
  raApiKey: "",
  autoFetchLibretroCovers: true,
  showAndroidApps: true,
  // null = ainda não migrado (calculado no primeiro boot a partir das pastas/jogos existentes)
  enabledPlatforms: null,
  customPlatforms: [],
  // Fundo: 'game' = arte do jogo em foco (estilo PS5), 'custom' = imagem do usuário, 'none' = liso
  wallpaperMode: 'game',
  wallpaperBlur: 40, // desfoque em px (0 a 40)
  wallpaperDim: 50, // escurecimento em % (0 a 100)
  screenscraperDevId: '',
  screenscraperDevPassword: '',
  screenscraperUser: '',
  screenscraperPassword: '',
  tgdbApiKey: '',
  lastActiveTab: 'all'
};

export const storageService = {
  // ---- Emulators ----
  loadEmulators(defaultPresets) {
    const saved = readLocalJson(LS_KEYS.EMULATORS, null);
    if (!Array.isArray(saved) || saved.length === 0) {
      return defaultPresets.map((e) => ({ ...e, isCustom: false }));
    }
    return saved;
  },

  saveEmulators(emulators) {
    writeLocalJson(LS_KEYS.EMULATORS, emulators);
  },

  // ---- Platform Folders & Default Emulators ----
  // Formato: { [platformId]: { treeUri, displayName, defaultEmulatorId, extensions, lastScannedAt } }
  loadPlatformConfigs() {
    return readLocalJson(LS_KEYS.FOLDERS, {});
  },

  savePlatformConfigs(configs) {
    writeLocalJson(LS_KEYS.FOLDERS, configs);
  },

  // ---- Settings ----
  loadSettings() {
    return { ...DEFAULT_SETTINGS, ...readLocalJson(LS_KEYS.SETTINGS, {}) };
  },

  saveSettings(settings) {
    writeLocalJson(LS_KEYS.SETTINGS, settings);
  },

  // ---- Mock Installed Packages (Browser Fallback) ----
  loadMockInstalled(defaultList) {
    const saved = readLocalJson(LS_KEYS.MOCK_INSTALLED, null);
    return Array.isArray(saved) ? saved : defaultList;
  },

  saveMockInstalled(pkgList) {
    writeLocalJson(LS_KEYS.MOCK_INSTALLED, pkgList);
  },

  // ---- Jogos sem capa em nenhuma fonte: { [gameId]: quando tentou } ----
  loadArtMisses() {
    return readLocalJson(LS_KEYS.ART_MISSES, {});
  },

  saveArtMisses(map) {
    writeLocalJson(LS_KEYS.ART_MISSES, map);
  },

  // ---- Games (IndexedDB) ----
  async loadAllGames() {
    const db = await openDB();
    if (!db) return readLocalJson('retronexus_games_fallback', []);
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_GAMES, 'readonly');
      const req = tx.objectStore(STORE_GAMES).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  },

  async saveGames(games) {
    const db = await openDB();
    if (!db) {
      writeLocalJson('retronexus_games_fallback', games);
      return;
    }
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_GAMES, 'readwrite');
      const store = tx.objectStore(STORE_GAMES);
      for (const game of games) {
        store.put(game);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  async saveGame(game) {
    return this.saveGames([game]);
  },

  async deleteGame(gameId) {
    const db = await openDB();
    if (!db) {
      const all = readLocalJson('retronexus_games_fallback', []).filter((g) => g.id !== gameId);
      writeLocalJson('retronexus_games_fallback', all);
      return;
    }
    return new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_GAMES, STORE_ARTWORK], 'readwrite');
      tx.objectStore(STORE_GAMES).delete(gameId);
      tx.objectStore(STORE_ARTWORK).delete(gameId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  async replacePlatformGames(platformId, newGames) {
    const db = await openDB();
    if (!db) {
      const existing = readLocalJson('retronexus_games_fallback', []);
      const filtered = existing.filter((g) => g.platformId !== platformId);
      writeLocalJson('retronexus_games_fallback', [...filtered, ...newGames]);
      return;
    }
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_GAMES, 'readwrite');
      const store = tx.objectStore(STORE_GAMES);
      const index = store.index('platformId');
      const cursorReq = index.openCursor(IDBKeyRange.only(platformId));
      cursorReq.onsuccess = (event) => {
        const cursor = event.target.result;
        if (cursor) {
          cursor.delete();
          cursor.continue();
        } else {
          for (const g of newGames) store.put(g);
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  // ---- Artwork Cache (IndexedDB) ----
  async loadAllArtwork() {
    const db = await openDB();
    if (!db) return {};
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_ARTWORK, 'readonly');
      const req = tx.objectStore(STORE_ARTWORK).getAll();
      req.onsuccess = () => {
        const map = {};
        for (const item of req.result || []) {
          map[item.gameId] = item;
        }
        resolve(map);
      };
      req.onerror = () => reject(req.error);
    });
  },

  async saveArtwork(gameId, coverUrl, heroUrl = '') {
    const db = await openDB();
    if (!db) return;
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_ARTWORK, 'readwrite');
      tx.objectStore(STORE_ARTWORK).put({
        gameId,
        coverUrl: coverUrl || '',
        heroUrl: heroUrl || coverUrl || '',
        updatedAt: Date.now()
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  async deleteArtwork(gameId) {
    const db = await openDB();
    if (!db) return;
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_ARTWORK, 'readwrite');
      tx.objectStore(STORE_ARTWORK).delete(gameId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  // ---- Full Export / Import / Reset ----
  async exportBackup() {
    const [games, artwork] = await Promise.all([this.loadAllGames(), this.loadAllArtwork()]);
    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      emulators: readLocalJson(LS_KEYS.EMULATORS, []),
      platformConfigs: readLocalJson(LS_KEYS.FOLDERS, {}),
      // A chave do RetroAchievements não vai no backup (o arquivo pode ser compartilhado)
      settings: { ...readLocalJson(LS_KEYS.SETTINGS, DEFAULT_SETTINGS), raApiKey: '' },
      games,
      artwork
    };
  },

  async importBackup(data) {
    if (!data || typeof data !== 'object') throw new Error('Backup inválido');
    if (Array.isArray(data.emulators)) this.saveEmulators(data.emulators);
    if (data.platformConfigs) this.savePlatformConfigs(data.platformConfigs);
    if (data.settings) {
      const current = this.loadSettings();
      this.saveSettings({ ...data.settings, raApiKey: data.settings.raApiKey || current.raApiKey || '' });
    }
    if (Array.isArray(data.games)) await this.saveGames(data.games);
    if (data.artwork && typeof data.artwork === 'object') {
      for (const [gameId, art] of Object.entries(data.artwork)) {
        await this.saveArtwork(gameId, art.coverUrl, art.heroUrl);
      }
    }
  },

  async clearAll() {
    Object.values(LS_KEYS).forEach((k) => localStorage.removeItem(k));
    localStorage.removeItem('retronexus_games_fallback');
    const db = await openDB();
    if (!db) return;
    return new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_GAMES, STORE_ARTWORK], 'readwrite');
      tx.objectStore(STORE_GAMES).clear();
      tx.objectStore(STORE_ARTWORK).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
};
