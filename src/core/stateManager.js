/**
 * stateManager.js
 * Gerenciador central de estado do RetroNexus:
 * - Plataformas, Emuladores (Presets + Manuais), Status de Instalação
 * - Biblioteca de ROMs, Capas/Hero Banners, Favoritos e Histórico Recente
 * - Escaneamento de pastas com preservação de metadados
 */

import platformsData from '../data/platforms.json';
import presetsData from '../data/emulatorsPresets.json';
import { storageService } from '../services/storageService.js';
import { nativeBridge, DEFAULT_MOCK_INSTALLED, DEMO_ROMS_BY_PLATFORM } from '../services/nativeBridge.js';
import { fetchGameArtwork } from '../services/scraperService.js';
import { cleanRomName, createRomId, generateProceduralCover } from '../utils/romParser.js';

// Nomes de pasta reconhecidos na configuração automática (padrões ES-DE, RetroArch, Batocera,
// Daijishō e nomes comuns). Comparação feita sem acentos, espaços ou pontuação.
export const PLATFORM_FOLDER_ALIASES = {
  psx: ['psx', 'ps1', 'psone', 'playstation', 'playstation1', 'sonyplaystation'],
  ps2: ['ps2', 'playstation2', 'sonyplaystation2'],
  psp: ['psp', 'playstationportable', 'sonypsp'],
  psvita: ['psvita', 'vita', 'playstationvita'],
  snes: ['snes', 'sfc', 'supernintendo', 'superfamicom', 'supernes'],
  n64: ['n64', 'nintendo64'],
  gc: ['gc', 'gamecube', 'ngc', 'nintendogamecube'],
  wii: ['wii', 'nintendowii'],
  gba: ['gba', 'gameboyadvance'],
  nds: ['nds', 'ds', 'nintendods'],
  '3ds': ['3ds', 'n3ds', 'nintendo3ds'],
  switch: ['switch', 'nsw', 'nintendoswitch'],
  dreamcast: ['dreamcast', 'dc', 'segadreamcast'],
  saturn: ['saturn', 'segasaturn'],
  pc: ['pc', 'windows', 'win', 'winlator'],
  rpgmaker: ['rpgmaker', 'rpg', 'joiplay']
};

function normalizeFolderName(name) {
  return String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

export function matchPlatformFolder(folderName, customPlatforms = []) {
  const norm = normalizeFolderName(folderName);
  if (!norm) return null;
  for (const [platformId, aliases] of Object.entries(PLATFORM_FOLDER_ALIASES)) {
    if (aliases.includes(norm)) return platformId;
  }
  // Consoles personalizados casam pela sigla ou pelo nome (ex: pasta "ps3" ou "PlayStation 3")
  for (const plat of customPlatforms) {
    if (normalizeFolderName(plat.short) === norm || normalizeFolderName(plat.name) === norm) return plat.id;
  }
  return null;
}

// Cores sóbrias para consoles personalizados (escolhidas em sequência)
export const CUSTOM_PLATFORM_COLORS = ['#c08a5b', '#6f9bb0', '#8fae7d', '#b07a9e', '#a99a62', '#7d87b8', '#b5736b', '#6aa39a'];

function normalizeExtensions(input) {
  const list = Array.isArray(input) ? input : String(input || '').split(/[\s,;]+/);
  return [...new Set(list.map((e) => e.trim().toLowerCase()).filter(Boolean).map((e) => (e.startsWith('.') ? e : `.${e}`)))];
}

// Plataformas de apps Android (preenchidas pelo PackageManager, não por pasta de ROMs)
export const APP_PLATFORM_IDS = ['androidgames', 'androidapps'];

// Chave reservada no store de capas para o papel de parede personalizado
export const WALLPAPER_KEY = '__wallpaper__';

function imageLoads(url, timeoutMs = 8000) {
  return new Promise((resolve) => {
    const img = new Image();
    const timer = setTimeout(() => resolve(false), timeoutMs);
    img.onload = () => { clearTimeout(timer); resolve(true); };
    img.onerror = () => { clearTimeout(timer); resolve(false); };
    img.src = url;
  });
}

export const SPECIAL_TABS = [
  { id: 'home', name: 'Início', short: 'INÍCIO', color: '#5aa9e6', special: true, home: true },
  { id: 'all', name: 'Todos os Jogos', short: 'TODOS', color: '#5b8cff', special: true },
  { id: 'recent', name: 'Jogados Recentemente', short: 'RECENTES', color: '#38d39f', special: true },
  { id: 'favorites', name: 'Favoritos', short: 'FAVORITOS', color: '#ffb84d', special: true }
];

class StateManager {
  constructor() {
    this._rebuildPlatforms([]);
    this.presets = presetsData.emulators;

    this.emulators = [];
    this.installedMap = {};
    this.platformConfigs = {};
    this.settings = {};
    this.games = [];
    this.artworkMap = {};

    this.activeTab = 'home';
    this.searchQuery = '';
    this.focusedIndex = 0;

    this.listeners = new Set();

    // Cache da lista visível (recalculada só quando jogos/aba/busca mudam, não a cada movimento do D-Pad)
    this._visibleCache = null;
    // Cache das capas SVG procedurais (evita regenerar o SVG a cada render da grade)
    this._coverCache = new Map();

    // Tela Início: prateleira focada e a coluna lembrada de cada prateleira
    this.homeRow = 0;
    this.homeCols = {};
    this._shelvesCache = null;

    // Fila de capas em segundo plano
    this._artQueueRunning = false;
    this._brokenArt = new Set();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(reason = 'update', detail = null) {
    // 'focus' e 'cover' não mudam quais jogos aparecem: as listas em cache continuam valendo
    if (reason !== 'focus' && reason !== 'cover') {
      this._visibleCache = null;
      this._shelvesCache = null;
    }
    for (const fn of this.listeners) {
      fn(this, reason, detail);
    }
  }

  /**
   * Catálogo = consoles conhecidos (platforms.json) + consoles personalizados do usuário.
   * As plataformas virtuais de apps Android ficam sempre no fim.
   */
  _rebuildPlatforms(customPlatforms) {
    const base = platformsData.filter((p) => !p.virtual);
    const virtual = platformsData.filter((p) => p.virtual);
    this.platforms = [...base, ...(customPlatforms || []), ...virtual];
    this.platformMap = new Map(this.platforms.map((p) => [p.id, p]));
  }

  async init() {
    this.settings = storageService.loadSettings();
    this.emulators = storageService.loadEmulators(this.presets);
    this._migratePresets();
    this.platformConfigs = storageService.loadPlatformConfigs();
    this.games = await storageService.loadAllGames();
    this.artworkMap = await storageService.loadAllArtwork();
    this._rebuildPlatforms(this.settings.customPlatforms);

    // Migração: quem já usava o app antes das abas configuráveis mantém os consoles
    // que tinham pasta ou jogos; instalação nova começa só com Todos/Recentes/Favoritos.
    if (!Array.isArray(this.settings.enabledPlatforms)) {
      const used = new Set([
        ...Object.entries(this.platformConfigs).filter(([, cfg]) => cfg?.treeUri).map(([pid]) => pid),
        ...this.games.filter((g) => !g.isApp).map((g) => g.platformId)
      ]);
      this.settings.enabledPlatforms = this.getRomPlatforms().map((p) => p.id).filter((pid) => used.has(pid));
      storageService.saveSettings(this.settings);
    }

    const validTabs = new Set(this.getTabs().map((t) => t.id));
    // Como no Steam Deck, o app sempre abre no Início
    this.activeTab = 'home';

    // Verifica instalação de todos os emuladores cadastrados
    await this.refreshInstalledStatus();

    // Apps Android instalados (jogos nativos + apps para uso como tela inicial)
    try {
      await this.syncAndroidApps({ quick: this.games.some((g) => g.isApp) });
    } catch (err) {
      console.warn('[Apps] Falha ao listar apps Android:', err);
    }

    // No navegador PC, se a biblioteca estiver totalmente vazia no primeiro acesso,
    // carrega uma coleção demo pronta para testar navegação via controle imediatamente.
    const hasRoms = this.games.some((g) => !g.isApp);
    const hasRomFolders = Object.values(this.platformConfigs).some((cfg) => cfg?.treeUri);
    if (!nativeBridge.isNative() && !hasRoms && !hasRomFolders) {
      await this.seedDemoLibrary();
    }

    this.emit('init');
    this.queueArtwork();
  }

  /**
   * Quando os presets mudam de versão (ex: intent corrigida), atualiza os emuladores padrão
   * salvos no aparelho. Os criados pelo usuário ficam como estão.
   */
  _migratePresets() {
    const version = presetsData.version || 1;
    if (this.settings.presetsVersion === version) return;
    // Presets não podem ser excluídos pela interface, então entram todos (inclusive os novos)
    const presetIds = new Set(this.presets.map((p) => p.id));
    const userEmulators = this.emulators.filter((e) => e.isCustom || !presetIds.has(e.id));
    this.emulators = [...this.presets.map((p) => ({ ...p, isCustom: false })), ...userEmulators];
    this.settings.presetsVersion = version;
    storageService.saveEmulators(this.emulators);
    storageService.saveSettings(this.settings);
  }

  // ---- Tela Início (prateleiras) ----
  isHome() {
    return this.activeTab === 'home' && !this.searchQuery.trim();
  }

  /**
   * Prateleiras do Início: continue jogando, favoritos, um por console e os apps Android.
   */
  getHomeShelves() {
    if (this._shelvesCache) return this._shelvesCache;
    const hidden = new Set(this.settings.homeLayout?.hidden || []);
    const shelves = this._allHomeShelves().filter((sh) => sh.games.length && !hidden.has(sh.id));
    for (const sh of shelves) sh.size = sh.games.length + (sh.moreTab ? 1 : 0);
    this._shelvesCache = shelves;
    return shelves;
  }

  /**
   * Todas as prateleiras possíveis, na ordem escolhida pelo usuário (as que ele nunca
   * mexeu ficam na ordem padrão, no fim). Inclui as escondidas e as vazias.
   */
  _allHomeShelves() {
    const games = this._gamesOfShownPlatforms();
    const byTitle = (a, b) => a.title.localeCompare(b.title);
    // Prateleiras longas mostram os primeiros e terminam num atalho "Ver todos" para a aba
    const SHELF_MAX = 24;
    const cap = (list, tab) => ({ games: list.slice(0, SHELF_MAX), total: list.length, moreTab: list.length > SHELF_MAX ? tab : null });
    const shelves = [];

    const played = games.filter((g) => g.lastPlayed > 0).sort((a, b) => b.lastPlayed - a.lastPlayed);
    if (played.length) {
      shelves.push({ id: 'recent', title: 'Continue jogando', feature: true, ...cap(played.slice(0, 15), null) });
    } else {
      const added = games.filter((g) => !g.isApp).sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
      shelves.push({ id: 'recent', title: 'Adicionados recentemente', feature: true, ...cap(added.slice(0, 15), null) });
    }

    shelves.push({ id: 'favorites', title: 'Favoritos', ...cap(games.filter((g) => g.favorite).sort(byTitle), 'favorites') });

    for (const col of this.settings.collections || []) {
      shelves.push({ id: `col:${col.id}`, title: col.name, collection: true, ...cap(this._collectionGames(col.id), `col:${col.id}`) });
    }

    const showApps = this.settings.showAndroidApps !== false;
    const ordered = [...this.getEnabledPlatforms(), ...(showApps ? this.platforms.filter((p) => p.virtual) : [])];
    for (const plat of ordered) {
      const list = games.filter((g) => g.platformId === plat.id).sort(byTitle);
      shelves.push({ id: plat.id, title: plat.name, color: plat.color, ...cap(list, plat.id) });
    }

    const order = this.settings.homeLayout?.order || [];
    const rank = (id) => {
      const i = order.indexOf(id);
      return i < 0 ? Infinity : i;
    };
    // sort estável: as que não estão na lista mantêm a ordem padrão
    return shelves
      .map((sh, i) => ({ sh, i }))
      .sort((x, y) => (rank(x.sh.id) === rank(y.sh.id) ? x.i - y.i : rank(x.sh.id) - rank(y.sh.id)))
      .map(({ sh }) => sh);
  }

  // Para a tela de personalização: todas as prateleiras, com quantos jogos e se estão escondidas
  getHomeShelfCatalog() {
    const hidden = new Set(this.settings.homeLayout?.hidden || []);
    return this._allHomeShelves().map((sh) => ({ id: sh.id, title: sh.id === 'recent' ? 'Continue jogando' : sh.title, total: sh.total, hidden: hidden.has(sh.id) }));
  }

  moveHomeShelf(shelfId, direction) {
    const ids = this._allHomeShelves().map((sh) => sh.id);
    const i = ids.indexOf(shelfId);
    const j = i + direction;
    if (i < 0 || j < 0 || j >= ids.length) return false;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    this.updateSettings({ homeLayout: { ...(this.settings.homeLayout || {}), order: ids } });
    return true;
  }

  setHomeShelfHidden(shelfId, hide) {
    const hidden = new Set(this.settings.homeLayout?.hidden || []);
    if (hide) hidden.add(shelfId);
    else hidden.delete(shelfId);
    this.updateSettings({ homeLayout: { ...(this.settings.homeLayout || {}), hidden: [...hidden] } });
  }

  resetHomeLayout() {
    this.updateSettings({ homeLayout: { order: [], hidden: [] } });
  }

  // ---- Coleções (listas do usuário, ex: "RPGs", "Para jogar com amigos") ----
  getCollections() {
    return this.settings.collections || [];
  }

  getCollectionTabs() {
    return this.getCollections().map((c) => ({
      id: `col:${c.id}`,
      name: c.name,
      short: c.name.toUpperCase(),
      color: '#c9a76b',
      special: true,
      collection: true
    }));
  }

  _collectionGames(colId) {
    const col = this.getCollections().find((c) => c.id === colId);
    if (!col) return [];
    const ids = new Set(col.gameIds);
    const shown = new Set([...(this.settings.enabledPlatforms || []), ...APP_PLATFORM_IDS]);
    return this.games.filter((g) => ids.has(g.id) && shown.has(g.platformId)).sort((a, b) => a.title.localeCompare(b.title));
  }

  createCollection(name, firstGameId = null) {
    const clean = String(name || '').trim().slice(0, 40);
    if (!clean) return null;
    const col = { id: `c${Date.now().toString(36)}`, name: clean, gameIds: firstGameId ? [firstGameId] : [] };
    this.updateSettings({ collections: [...this.getCollections(), col] });
    return col;
  }

  renameCollection(colId, name) {
    const clean = String(name || '').trim().slice(0, 40);
    if (!clean) return;
    this.updateSettings({ collections: this.getCollections().map((c) => (c.id === colId ? { ...c, name: clean } : c)) });
  }

  deleteCollection(colId) {
    this.updateSettings({ collections: this.getCollections().filter((c) => c.id !== colId) });
    if (this.activeTab === `col:${colId}`) this.setActiveTab('home');
  }

  setGameInCollection(colId, gameId, inside) {
    this.updateSettings({
      collections: this.getCollections().map((c) => {
        if (c.id !== colId) return c;
        const ids = c.gameIds.filter((id) => id !== gameId);
        return { ...c, gameIds: inside ? [...ids, gameId] : ids };
      })
    });
  }

  getHomeFocus() {
    const shelves = this.getHomeShelves();
    if (shelves.length === 0) return { row: 0, col: 0, shelf: null };
    const row = Math.min(Math.max(0, this.homeRow), shelves.length - 1);
    const shelf = shelves[row];
    const col = Math.min(Math.max(0, this.homeCols[shelf.id] || 0), shelf.size - 1);
    return { row, col, shelf };
  }

  setHomeFocus(row, col) {
    const shelves = this.getHomeShelves();
    if (shelves.length === 0) return;
    const r = Math.min(Math.max(0, row), shelves.length - 1);
    const shelf = shelves[r];
    this.homeRow = r;
    if (col !== undefined) this.homeCols[shelf.id] = Math.min(Math.max(0, col), shelf.size - 1);
    this.emit('focus');
  }

  getTabs() {
    const showApps = this.settings.showAndroidApps !== false;
    const appTabs = showApps ? this.platforms.filter((p) => p.virtual) : [];
    return [...SPECIAL_TABS, ...this.getCollectionTabs(), ...this.getEnabledPlatforms(), ...appTabs];
  }

  /**
   * Todas as plataformas de ROMs do catálogo (conhecidas + personalizadas), sem as de apps Android.
   * Usada para vincular emuladores; as abas usam só as adicionadas pelo usuário.
   */
  getRomPlatforms() {
    return this.platforms.filter((p) => !p.virtual);
  }

  /**
   * Consoles que o usuário adicionou, na ordem escolhida por ele (viram abas).
   */
  getEnabledPlatforms() {
    return (this.settings.enabledPlatforms || [])
      .map((pid) => this.platformMap.get(pid))
      .filter((p) => p && !p.virtual);
  }

  /**
   * Consoles do catálogo que ainda não foram adicionados.
   */
  getAvailablePlatforms() {
    const enabled = new Set(this.settings.enabledPlatforms || []);
    return this.getRomPlatforms().filter((p) => !enabled.has(p.id));
  }

  isPlatformEnabled(platformId) {
    return (this.settings.enabledPlatforms || []).includes(platformId);
  }

  enablePlatform(platformId, { silent = false } = {}) {
    const plat = this.getPlatform(platformId);
    if (!plat || plat.virtual || this.isPlatformEnabled(platformId)) return false;
    this.settings.enabledPlatforms = [...(this.settings.enabledPlatforms || []), platformId];
    storageService.saveSettings(this.settings);
    if (!silent) this.emit('platforms');
    return true;
  }

  /**
   * Move um console uma posição para a esquerda (-1) ou direita (+1) na barra de abas.
   */
  movePlatform(platformId, direction) {
    const list = [...(this.settings.enabledPlatforms || [])];
    const idx = list.indexOf(platformId);
    const next = idx + direction;
    if (idx < 0 || next < 0 || next >= list.length) return false;
    [list[idx], list[next]] = [list[next], list[idx]];
    this.settings.enabledPlatforms = list;
    storageService.saveSettings(this.settings);
    this.emit('platforms');
    return true;
  }

  /**
   * Remove o console das abas e tira os jogos dele da biblioteca (os arquivos no
   * aparelho não são tocados). Console personalizado também sai do catálogo.
   */
  async removePlatform(platformId) {
    const plat = this.getPlatform(platformId);
    if (!plat || plat.virtual) return false;

    this.settings.enabledPlatforms = (this.settings.enabledPlatforms || []).filter((pid) => pid !== platformId);
    if (plat.custom) {
      this.settings.customPlatforms = (this.settings.customPlatforms || []).filter((p) => p.id !== platformId);
      this._rebuildPlatforms(this.settings.customPlatforms);
    }
    storageService.saveSettings(this.settings);

    delete this.platformConfigs[platformId];
    storageService.savePlatformConfigs(this.platformConfigs);

    await storageService.replacePlatformGames(platformId, []);
    this.games = this.games.filter((g) => g.platformId !== platformId);

    if (this.activeTab === platformId) {
      this.activeTab = 'home';
      this.focusedIndex = 0;
      this.settings.lastActiveTab = 'home';
      storageService.saveSettings(this.settings);
    }
    this.emit('platforms');
    return true;
  }

  /**
   * Cria um console que não está no catálogo (ex: PS3, Xbox, MAME) e já o adiciona às abas.
   */
  addCustomPlatform({ name, short, extensions, maker = '' }) {
    const cleanName = String(name || '').trim();
    const cleanShort = String(short || '').trim().toUpperCase().slice(0, 10);
    const exts = normalizeExtensions(extensions);
    if (!cleanName) throw new Error('Informe o nome do console.');
    if (!cleanShort) throw new Error('Informe a sigla que aparece na aba.');
    if (exts.length === 0) throw new Error('Informe ao menos uma extensão de arquivo (ex: .iso).');
    if (this.getRomPlatforms().some((p) => p.short.toUpperCase() === cleanShort)) {
      throw new Error(`Já existe um console com a sigla ${cleanShort}.`);
    }

    const custom = this.settings.customPlatforms || [];
    const slug = cleanShort.toLowerCase().replace(/[^a-z0-9]/g, '') || 'console';
    const platform = {
      id: `custom-${slug}-${Date.now().toString(36)}`,
      name: cleanName,
      short: cleanShort,
      maker: String(maker || '').trim() || 'Personalizado',
      color: CUSTOM_PLATFORM_COLORS[custom.length % CUSTOM_PLATFORM_COLORS.length],
      extensions: exts,
      libretro: '',
      screenscraperId: null,
      tgdbId: null,
      custom: true
    };
    this.settings.customPlatforms = [...custom, platform];
    this._rebuildPlatforms(this.settings.customPlatforms);
    this.enablePlatform(platform.id, { silent: true });
    this.emit('platforms');
    return platform;
  }

  getPlatform(platformId) {
    return this.platformMap.get(platformId) || null;
  }

  getEmulator(emulatorId) {
    return this.emulators.find((e) => e.id === emulatorId) || null;
  }

  isPackageInstalled(packageName) {
    return Boolean(this.installedMap[packageName]?.installed);
  }

  async refreshInstalledStatus() {
    const pkgs = this.emulators.map((e) => e.packageName).filter(Boolean);
    this.installedMap = await nativeBridge.checkInstalledPackages(pkgs);
    this.emit('installed');
    return this.installedMap;
  }

  /**
   * Alterna se um pacote é considerado instalado no modo de simulação PC.
   */
  async toggleMockInstalled(packageName) {
    if (nativeBridge.isNative()) return;
    const current = new Set(storageService.loadMockInstalled(DEFAULT_MOCK_INSTALLED));
    if (current.has(packageName)) current.delete(packageName);
    else current.add(packageName);
    storageService.saveMockInstalled([...current]);
    await this.refreshInstalledStatus();
  }

  /**
   * Retorna os emuladores compatíveis com uma plataforma (ordenados: instalados primeiro).
   */
  getEmulatorsForPlatform(platformId) {
    return this.emulators
      .filter((e) => Array.isArray(e.platforms) && e.platforms.includes(platformId))
      .sort((a, b) => Number(this.isPackageInstalled(b.packageName)) - Number(this.isPackageInstalled(a.packageName)));
  }

  /**
   * Resolve qual emulador será disparado para determinado jogo.
   */
  resolveEmulatorForGame(game) {
    if (!game) return null;
    if (game.emulatorIdOverride) {
      const override = this.getEmulator(game.emulatorIdOverride);
      if (override) return override;
    }
    const cfg = this.platformConfigs[game.platformId];
    const candidates = this.getEmulatorsForPlatform(game.platformId);
    if (cfg?.defaultEmulatorId) {
      const def = this.getEmulator(cfg.defaultEmulatorId);
      // Padrão desinstalado não deve travar o jogo se houver outro compatível instalado
      if (def && (this.isPackageInstalled(def.packageName) || !candidates.some((e) => this.isPackageInstalled(e.packageName)))) {
        return def;
      }
    }
    return candidates[0] || null;
  }

  /**
   * Retorna os jogos filtrados pela aba ativa e pela busca rápida.
   */
  getVisibleGames() {
    const cache = this._visibleCache;
    if (cache && cache.tab === this.activeTab && cache.query === this.searchQuery) {
      return cache.list;
    }
    const list = this._computeVisibleGames();
    this._visibleCache = { tab: this.activeTab, query: this.searchQuery, list };
    return list;
  }

  // Só entram em Todos/Recentes/Favoritos os jogos de consoles adicionados (e os apps Android)
  _gamesOfShownPlatforms() {
    const shown = new Set([...(this.settings.enabledPlatforms || []), ...APP_PLATFORM_IDS]);
    return this.games.filter((g) => shown.has(g.platformId));
  }

  _computeVisibleGames() {
    let list = this._gamesOfShownPlatforms();

    if (this.activeTab === 'favorites') {
      list = list.filter((g) => g.favorite);
    } else if (this.activeTab === 'recent') {
      list = list.filter((g) => g.lastPlayed > 0).sort((a, b) => b.lastPlayed - a.lastPlayed);
    } else if (this.activeTab === 'home') {
      // Busca a partir do Início procura em tudo, apps inclusive
    } else if (this.activeTab.startsWith('col:')) {
      list = this._collectionGames(this.activeTab.slice(4));
    } else if (this.activeTab === 'all') {
      list = list.filter((g) => g.platformId !== 'androidapps');
    } else {
      list = list.filter((g) => g.platformId === this.activeTab);
    }

    const q = this.searchQuery.trim().toLowerCase();
    if (q) {
      list = list.filter((g) => {
        const plat = this.getPlatform(g.platformId);
        return (
          g.title.toLowerCase().includes(q) ||
          g.fileName.toLowerCase().includes(q) ||
          (plat?.name.toLowerCase().includes(q)) ||
          (plat?.short.toLowerCase().includes(q))
        );
      });
    }

    if (this.activeTab !== 'recent') {
      list.sort((a, b) => {
        if (a.favorite !== b.favorite) return Number(b.favorite) - Number(a.favorite);
        return a.title.localeCompare(b.title);
      });
    }

    return list;
  }

  getTabCount(tabId) {
    if (tabId === 'home') return null;
    const shown = this._gamesOfShownPlatforms();
    if (tabId.startsWith('col:')) return this._collectionGames(tabId.slice(4)).length;
    if (tabId === 'all') return shown.filter((g) => g.platformId !== 'androidapps').length;
    if (tabId === 'favorites') return shown.filter((g) => g.favorite).length;
    if (tabId === 'recent') return shown.filter((g) => g.lastPlayed > 0).length;
    return this.games.filter((g) => g.platformId === tabId).length;
  }

  setActiveTab(tabId) {
    this.activeTab = tabId;
    this.focusedIndex = 0;
    this.settings.lastActiveTab = tabId;
    storageService.saveSettings(this.settings);
    this.emit('tab');
  }

  cycleTab(direction) {
    const tabs = this.getTabs();
    const idx = tabs.findIndex((t) => t.id === this.activeTab);
    const nextIdx = (idx + direction + tabs.length) % tabs.length;
    this.setActiveTab(tabs[nextIdx].id);
  }

  setSearchQuery(query) {
    this.searchQuery = query;
    this.focusedIndex = 0;
    this.emit('search');
  }

  setFocusedIndex(idx) {
    const visible = this.getVisibleGames();
    if (visible.length === 0) {
      this.focusedIndex = 0;
    } else {
      this.focusedIndex = Math.max(0, Math.min(idx, visible.length - 1));
    }
    this.emit('focus');
  }

  getFocusedGame() {
    if (this.isHome()) {
      const { shelf, col } = this.getHomeFocus();
      return shelf?.games[col] || null;
    }
    const visible = this.getVisibleGames();
    return visible[this.focusedIndex] || null;
  }

  getGameCover(game) {
    if (!game) return '';
    const art = this.artworkMap[game.id];
    if (art?.coverUrl) return art.coverUrl;
    if (game.iconUrl) return game.iconUrl;
    return this.getPlaceholderCover(game);
  }

  // Capa gerada, usada também quando a imagem baixada falha ao carregar
  getPlaceholderCover(game) {
    const key = `${game.platformId}|${game.title}`;
    let cover = this._coverCache.get(key);
    if (!cover) {
      cover = generateProceduralCover(game.title, this.getPlatform(game.platformId));
      this._coverCache.set(key, cover);
    }
    return cover;
  }

  getGameHero(game) {
    if (!game) return '';
    const art = this.artworkMap[game.id];
    return art?.heroUrl || art?.coverUrl || '';
  }

  // ---- Papel de parede ----
  // A imagem escolhida fica no IndexedDB (store de capas) com uma chave reservada.
  getCustomWallpaper() {
    return this.artworkMap[WALLPAPER_KEY]?.coverUrl || '';
  }

  /**
   * URL do fundo da tela principal conforme o modo escolhido.
   */
  getBackdropUrl(focusedGame) {
    const mode = this.settings.wallpaperMode || 'game';
    if (mode === 'none') return '';
    if (mode === 'custom') return this.getCustomWallpaper();
    return this.getGameHero(focusedGame);
  }

  async setCustomWallpaper(dataUrl) {
    await storageService.saveArtwork(WALLPAPER_KEY, dataUrl, dataUrl);
    this.artworkMap[WALLPAPER_KEY] = { gameId: WALLPAPER_KEY, coverUrl: dataUrl, heroUrl: dataUrl, updatedAt: Date.now() };
    this.updateSettings({ wallpaperMode: 'custom' });
  }

  async clearCustomWallpaper() {
    await storageService.deleteArtwork(WALLPAPER_KEY);
    delete this.artworkMap[WALLPAPER_KEY];
    this.updateSettings({ wallpaperMode: 'game' });
  }

  // ---- CRUD de Emuladores ----
  async saveEmulator(emulatorData) {
    const clean = {
      id: emulatorData.id || `custom_${Date.now().toString(36)}`,
      name: emulatorData.name.trim(),
      packageName: emulatorData.packageName.trim(),
      activity: (emulatorData.activity || '').trim(),
      action: (emulatorData.action || 'android.intent.action.VIEW').trim(),
      category: (emulatorData.category || '').trim(),
      mimeType: (emulatorData.mimeType || '').trim(),
      romMode: emulatorData.romMode || 'data',
      romExtraKey: (emulatorData.romExtraKey || '').trim(),
      romExtraType: emulatorData.romExtraType || 'string',
      romFormat: emulatorData.romFormat || 'uri',
      extraArgs: (emulatorData.extraArgs || '').trim(),
      flags: Array.isArray(emulatorData.flags) && emulatorData.flags.length
        ? emulatorData.flags
        : ['CLEAR_TASK', 'CLEAR_TOP'],
      platforms: Array.isArray(emulatorData.platforms) ? emulatorData.platforms : [],
      cores: emulatorData.cores || {},
      extensions: Array.isArray(emulatorData.extensions) ? emulatorData.extensions : [],
      notes: (emulatorData.notes || '').trim(),
      isCustom: emulatorData.isCustom ?? true
    };

    const idx = this.emulators.findIndex((e) => e.id === clean.id);
    if (idx >= 0) {
      this.emulators[idx] = clean;
    } else {
      this.emulators.push(clean);
    }

    storageService.saveEmulators(this.emulators);
    await this.refreshInstalledStatus();
    this.emit('emulators');
    return clean;
  }

  async deleteEmulator(emulatorId) {
    this.emulators = this.emulators.filter((e) => e.id !== emulatorId);
    storageService.saveEmulators(this.emulators);
    await this.refreshInstalledStatus();
    this.emit('emulators');
  }

  async resetEmulatorPresets() {
    const customOnly = this.emulators.filter((e) => e.isCustom);
    this.emulators = [
      ...this.presets.map((e) => ({ ...e, isCustom: false })),
      ...customOnly
    ];
    storageService.saveEmulators(this.emulators);
    await this.refreshInstalledStatus();
    this.emit('emulators');
  }

  // ---- Configuração de Pastas & Escaneamento ----
  getPlatformExtensions(platformId) {
    const cfg = this.platformConfigs[platformId];
    if (cfg?.extensions?.length) return cfg.extensions;

    const platform = this.getPlatform(platformId);
    const baseExts = new Set(platform?.extensions || []);
    // Também inclui extensões customizadas declaradas no emulador padrão da plataforma
    const defEmu = cfg?.defaultEmulatorId ? this.getEmulator(cfg.defaultEmulatorId) : null;
    if (defEmu?.extensions?.length) {
      for (const ext of defEmu.extensions) baseExts.add(ext);
    }
    return [...baseExts];
  }

  updatePlatformConfig(platformId, patch) {
    const prev = this.platformConfigs[platformId] || {};
    this.platformConfigs[platformId] = { ...prev, ...patch };
    storageService.savePlatformConfigs(this.platformConfigs);
    this.emit('folders');
  }

  async pickAndConfigureFolder(platformId) {
    const platform = this.getPlatform(platformId);
    const picked = await nativeBridge.pickRomDirectory(platformId, platform?.name);
    if (!picked || picked.cancelled) return null;

    this.enablePlatform(platformId, { silent: true });

    // Emulador fica em "Automático" até o usuário escolher um: assim instalar outro depois funciona sozinho
    this.updatePlatformConfig(platformId, {
      treeUri: picked.treeUri,
      rootDocId: '',
      displayName: picked.displayName
    });

    const count = await this.scanPlatform(platformId);
    return { picked, count };
  }

  async scanPlatform(platformId) {
    const cfg = this.platformConfigs[platformId];
    if (!cfg?.treeUri) return 0;

    const extensions = this.getPlatformExtensions(platformId);
    const scannedFiles = await nativeBridge.scanRomDirectory({
      treeUri: cfg.treeUri,
      rootDocId: cfg.rootDocId || '',
      platformId,
      extensions,
      recursive: true
    });

    // Preserva metadados já editados pelo usuário (favorito, título, emulador override, histórico)
    const prevById = new Map(
      this.games.filter((g) => g.platformId === platformId).map((g) => [g.id, g])
    );

    const scannedGames = scannedFiles.map((file) => {
      // ID pelo caminho físico: o mesmo arquivo mantém favoritos/histórico mesmo se a pasta
      // for escolhida de outro jeito (direto ou via configuração automática da raiz ROMs/).
      const id = createRomId(platformId, file.path || file.uri || file.fileName);
      const prev = prevById.get(id);
      return {
        id,
        platformId,
        fileName: file.fileName,
        title: prev?.customTitle ? prev.title : cleanRomName(file.fileName),
        customTitle: prev?.customTitle || false,
        uri: file.uri,
        path: file.path || '',
        size: file.size || 0,
        favorite: prev?.favorite || false,
        playCount: prev?.playCount || 0,
        lastPlayed: prev?.lastPlayed || 0,
        emulatorIdOverride: prev?.emulatorIdOverride || '',
        coreOverride: prev?.coreOverride || '',
        addedAt: prev?.addedAt || Date.now()
      };
    });

    // Jogos removidos manualmente continuam ocultos (a ROM segue no disco)
    const excluded = new Set(cfg.excludedIds || []);
    const nextPlatformGames = scannedGames.filter((g) => !excluded.has(g.id));

    await storageService.replacePlatformGames(platformId, nextPlatformGames);
    this.games = [
      ...this.games.filter((g) => g.platformId !== platformId),
      ...nextPlatformGames
    ];

    this.updatePlatformConfig(platformId, { lastScannedAt: Date.now() });
    this.queueArtwork();
    this.emit('games');
    return nextPlatformGames.length;
  }

  /**
   * Configuração automática: o usuário escolhe a pasta raiz (ex: ROMs/) uma única vez;
   * cada subpasta com nome conhecido (psx, snes, n3ds...) vira a pasta da plataforma,
   * com o primeiro emulador instalado como padrão, e é escaneada em seguida.
   */
  async autoConfigureFromRoot() {
    const root = await nativeBridge.pickRomDirectory('root', 'ROMs');
    if (!root || root.cancelled) return null;

    const subfolders = await nativeBridge.listSubfolders(root);
    const matched = [];
    const ignored = [];
    for (const folder of subfolders) {
      const platformId = matchPlatformFolder(folder.name, this.settings.customPlatforms || []);
      if (!platformId || matched.some((m) => m.platformId === platformId)) {
        ignored.push(folder.name);
        continue;
      }
      matched.push({ platformId, folder });
    }

    for (const { platformId, folder } of matched) {
      this.enablePlatform(platformId, { silent: true });
      const existing = this.platformConfigs[platformId] || {};
      this.platformConfigs[platformId] = {
        ...existing,
        treeUri: folder.treeUri,
        rootDocId: folder.rootDocId || '',
        displayName: `${root.displayName}/${folder.name}`
      };
    }
    storageService.savePlatformConfigs(this.platformConfigs);

    let total = 0;
    const errors = [];
    for (const { platformId } of matched) {
      try {
        total += await this.scanPlatform(platformId);
      } catch (err) {
        errors.push({ platformId, message: err?.message || String(err) });
      }
    }
    this.emit('folders');
    return { root, matched: matched.map((m) => m.platformId), ignored, total, errors };
  }

  /**
   * Sincroniza os apps Android instalados com as plataformas "Jogos Android" e "Apps".
   * Preserva favoritos, contagem de jogadas e títulos editados. Com quick=true, só refaz
   * a lista (com ícones) se algum app foi instalado/removido desde a última vez.
   */
  async syncAndroidApps({ quick = false } = {}) {
    if (this.settings.showAndroidApps === false) return false;

    if (quick) {
      const light = await nativeBridge.listInstalledApps({ includeIcons: false });
      const current = new Set(this.games.filter((g) => g.isApp).map((g) => g.packageName));
      const excluded = new Set(APP_PLATFORM_IDS.flatMap((pid) => this.platformConfigs[pid]?.excludedIds || []));
      const incoming = light.filter((a) => {
        const pid = a.isGame ? 'androidgames' : 'androidapps';
        return !excluded.has(createRomId(pid, a.packageName));
      });
      const same = incoming.length === current.size && incoming.every((a) => current.has(a.packageName));
      if (same) return false;
    }

    const apps = await nativeBridge.listInstalledApps({ includeIcons: true });
    const prevById = new Map(this.games.filter((g) => g.isApp).map((g) => [g.id, g]));

    for (const platformId of APP_PLATFORM_IDS) {
      const wantGames = platformId === 'androidgames';
      const excluded = new Set(this.platformConfigs[platformId]?.excludedIds || []);
      const platformGames = apps
        .filter((a) => Boolean(a.isGame) === wantGames)
        .map((a) => {
          const id = createRomId(platformId, a.packageName);
          const prev = prevById.get(id);
          return {
            id,
            platformId,
            isApp: true,
            packageName: a.packageName,
            activity: a.activity || '',
            iconUrl: a.iconUrl || '',
            isSystem: Boolean(a.isSystem),
            fileName: a.packageName,
            title: prev?.customTitle ? prev.title : a.label || a.packageName,
            customTitle: prev?.customTitle || false,
            uri: '',
            path: '',
            size: 0,
            favorite: prev?.favorite || false,
            playCount: prev?.playCount || 0,
            lastPlayed: prev?.lastPlayed || 0,
            emulatorIdOverride: '',
            coreOverride: '',
            addedAt: prev?.addedAt || a.installTime || Date.now()
          };
        })
        .filter((g) => !excluded.has(g.id));

      await storageService.replacePlatformGames(platformId, platformGames);
      this.games = [...this.games.filter((g) => g.platformId !== platformId), ...platformGames];
    }

    this.emit('games');
    return true;
  }

  /**
   * Liga/desliga as abas de apps Android (útil para quem não usa o RetroNexus como tela inicial).
   */
  async setShowAndroidApps(enabled) {
    this.updateSettings({ showAndroidApps: enabled });
    if (enabled) {
      await this.syncAndroidApps();
    } else {
      for (const platformId of APP_PLATFORM_IDS) {
        await storageService.replacePlatformGames(platformId, []);
      }
      this.games = this.games.filter((g) => !g.isApp);
      if (APP_PLATFORM_IDS.includes(this.activeTab)) {
        this.activeTab = 'home';
        this.focusedIndex = 0;
        this.settings.lastActiveTab = 'home';
        storageService.saveSettings(this.settings);
      }
      this.emit('games');
    }
  }

  /**
   * Escaneia todas as plataformas configuradas. Uma pasta com erro (ex: permissão SAF expirada)
   * não interrompe as demais; os erros são devolvidos para a UI.
   */
  async scanAllConfiguredPlatforms() {
    let total = 0;
    const errors = [];
    // Só os consoles que estão nas abas (config antiga de console removido fica de fora)
    for (const platformId of this.settings.enabledPlatforms || []) {
      const cfg = this.platformConfigs[platformId];
      if (!cfg?.treeUri) continue;
      try {
        total += await this.scanPlatform(platformId);
      } catch (err) {
        errors.push({ platformId, message: err?.message || String(err) });
      }
    }
    return { total, errors };
  }

  // ---- Ações de Jogo ----
  async updateGame(gameId, patch) {
    const idx = this.games.findIndex((g) => g.id === gameId);
    if (idx < 0) return null;
    const updated = { ...this.games[idx], ...patch };
    this.games[idx] = updated;
    await storageService.saveGame(updated);
    this.emit('games');
    return updated;
  }

  async toggleFavorite(gameId) {
    const game = this.games.find((g) => g.id === gameId);
    if (!game) return null;
    return this.updateGame(gameId, { favorite: !game.favorite });
  }

  async removeGame(gameId) {
    const game = this.games.find((g) => g.id === gameId);
    const visibleIdx = this.getVisibleGames().findIndex((g) => g.id === gameId);
    this.games = this.games.filter((g) => g.id !== gameId);
    // Mantém o foco no vizinho em vez de pular para o primeiro da lista
    if (visibleIdx >= 0 && visibleIdx < this.focusedIndex) this.focusedIndex--;
    delete this.artworkMap[gameId];
    await storageService.deleteGame(gameId);
    // Mantém o jogo oculto nos próximos escaneamentos (a ROM continua no disco)
    if (game) {
      const cfg = this.platformConfigs[game.platformId] || {};
      const excludedIds = [...new Set([...(cfg.excludedIds || []), gameId])];
      this.platformConfigs[game.platformId] = { ...cfg, excludedIds };
      storageService.savePlatformConfigs(this.platformConfigs);
    }
    this.emit('games');
  }

  /**
   * Volta a exibir jogos removidos de uma plataforma (no próximo escaneamento).
   */
  restoreRemovedGames(platformId) {
    const cfg = this.platformConfigs[platformId];
    if (!cfg?.excludedIds?.length) return 0;
    const count = cfg.excludedIds.length;
    this.updatePlatformConfig(platformId, { excludedIds: [] });
    return count;
  }

  async setGameArtwork(gameId, coverUrl, heroUrl = '', { quiet = false } = {}) {
    await storageService.saveArtwork(gameId, coverUrl, heroUrl);
    this.artworkMap[gameId] = { gameId, coverUrl, heroUrl: heroUrl || coverUrl, updatedAt: Date.now() };
    // quiet: a interface só troca a imagem daquele card, sem redesenhar a tela toda
    this.emit(quiet ? 'cover' : 'artwork', gameId);
  }

  /**
   * Busca em segundo plano as capas que faltam. Roda um jogo por vez para não
   * travar a navegação; jogos sem capa em nenhuma fonte só são tentados de novo
   * depois de 7 dias.
   */
  queueArtwork() {
    if (this._artQueueRunning || this.settings.autoFetchLibretroCovers === false) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    this._artQueueRunning = true;
    const RETRY_MS = 7 * 24 * 60 * 60 * 1000;
    const misses = storageService.loadArtMisses();
    const inFlight = new Set();
    let stop = false;

    const pickNext = () => {
      const now = Date.now();
      // Começa pelo que está na tela: jogos recentes e favoritos primeiro
      return this._gamesOfShownPlatforms()
        .filter((g) => !g.isApp && !inFlight.has(g.id) && !this.artworkMap[g.id]?.coverUrl && !(now - (misses[g.id] || 0) < RETRY_MS))
        .sort((a, b) => (b.lastPlayed || 0) - (a.lastPlayed || 0) || Number(b.favorite) - Number(a.favorite))[0];
    };

    const worker = async () => {
      for (let next = pickNext(); next && !stop; next = pickNext()) {
        inFlight.add(next.id);
        try {
          const res = await this.findGameArtwork(next);
          // Link que já falhou só volta se carregar agora (pode ter sido só a rede lenta)
          const ok = res && (!this._brokenArt.has(res.coverUrl) || (await imageLoads(res.coverUrl)));
          if (ok && this.games.some((g) => g.id === next.id)) {
            await this.setGameArtwork(next.id, res.coverUrl, res.heroUrl, { quiet: true });
          } else {
            misses[next.id] = Date.now();
          }
          storageService.saveArtMisses(misses);
        } catch {
          // Sem resposta (rede caiu, limite da API): para e tenta na próxima abertura
          stop = true;
        }
      }
    };

    // Três buscas por vez: rápido o bastante sem disputar a rede com a navegação
    Promise.all([worker(), worker(), worker()]).finally(() => {
      this._artQueueRunning = false;
    });
  }

  /**
   * A capa salva não carregou (link morto). Apaga e devolve o jogo para a fila;
   * o link fica marcado para não ser aceito de novo nesta sessão.
   */
  async forgetBrokenArtwork(gameId) {
    const art = this.artworkMap[gameId];
    if (!art?.coverUrl || art.coverUrl.startsWith('data:')) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    this._brokenArt.add(art.coverUrl);
    delete this.artworkMap[gameId];
    await storageService.deleteArtwork(gameId);
    this.queueArtwork();
  }


  async clearGameArtwork(gameId) {
    await storageService.deleteArtwork(gameId);
    delete this.artworkMap[gameId];
    // O usuário tirou a capa de propósito: a busca automática não coloca outra
    const misses = storageService.loadArtMisses();
    misses[gameId] = Number.MAX_SAFE_INTEGER;
    storageService.saveArtMisses(misses);
    this.emit('artwork');
  }

  // Nome corrigido pelo usuário: vale tentar a capa de novo na hora
  retryArtwork(gameId) {
    const misses = storageService.loadArtMisses();
    if (gameId in misses) {
      delete misses[gameId];
      storageService.saveArtMisses(misses);
    }
    this.queueArtwork();
  }

  /**
   * Busca capa sem salvar (usada no modal de edição, que só grava ao clicar em Salvar).
   */
  async findGameArtwork(game, titleOverride = '') {
    if (!game) return null;
    const platform = this.getPlatform(game.platformId);
    return fetchGameArtwork(
      { title: titleOverride || game.title, fileName: titleOverride ? '' : game.fileName },
      platform,
      this.settings
    );
  }

  async scrapeGameArtwork(gameId) {
    const game = this.games.find((g) => g.id === gameId);
    if (!game) return null;
    const result = await this.findGameArtwork(game);
    if (result) {
      await this.setGameArtwork(game.id, result.coverUrl, result.heroUrl);
    }
    return result;
  }

  async scrapeMissingArtwork(onProgress) {
    // Apps Android já têm ícone e não existem nas bases de capas de jogos retrô
    const missing = this._gamesOfShownPlatforms().filter((g) => !g.isApp && !this.artworkMap[g.id]?.coverUrl);
    let found = 0;
    for (let i = 0; i < missing.length; i++) {
      const game = missing[i];
      if (onProgress) onProgress(i + 1, missing.length, game.title);
      try {
        if (await this.scrapeGameArtwork(game.id)) found++;
      } catch (err) {
        // Uma fonte fora do ar não pode interromper os outros jogos
        console.warn('[Capas] falhou para', game.title, err?.message || err);
      }
    }
    return { total: missing.length, found };
  }

  async launchGame(gameId) {
    const game = this.games.find((g) => g.id === gameId);
    if (!game) throw new Error('Jogo não encontrado.');

    if (game.isApp) {
      const result = await nativeBridge.launchApp(game);
      await this.updateGame(game.id, {
        lastPlayed: Date.now(),
        playCount: (game.playCount || 0) + 1
      });
      // Pseudo-emulador para a UI (prévia da Intent e toasts)
      const emulator = { id: 'android-app', name: game.title, packageName: game.packageName, isAppLauncher: true };
      return { game, emulator, result };
    }

    const emulator = this.resolveEmulatorForGame(game);
    if (!emulator) {
      throw new Error('Nenhum emulador para este console. Aperte Start e veja a aba Emuladores.');
    }

    const result = await nativeBridge.launchGame(game, emulator);
    await this.updateGame(game.id, {
      lastPlayed: Date.now(),
      playCount: (game.playCount || 0) + 1
    });

    return { game, emulator, result };
  }

  // ---- Configurações & Demo ----
  updateSettings(patch) {
    this.settings = { ...this.settings, ...patch };
    storageService.saveSettings(this.settings);
    this.emit('settings');
  }

  /**
   * Biblioteca de exemplo para testar no navegador. Nunca sobrescreve a pasta real de um console.
   */
  async seedDemoLibrary() {
    const demoPlatforms = ['ps2', 'psp', 'psx', 'snes', 'n64', 'gba', 'nds', '3ds', 'dreamcast', 'switch', 'pc'];
    const now = Date.now();
    const seededGames = [];

    for (const platformId of demoPlatforms) {
      const realFolder = this.platformConfigs[platformId]?.treeUri;
      if (realFolder && !realFolder.startsWith('mock://')) continue;
      this.enablePlatform(platformId, { silent: true });
      const files = DEMO_ROMS_BY_PLATFORM[platformId] || [];
      const emu = this.getEmulatorsForPlatform(platformId)[0];
      this.platformConfigs[platformId] = {
        treeUri: `mock://roms/${platformId}`,
        displayName: `/ROMs/${this.getPlatform(platformId)?.short || platformId} (Demo)`,
        defaultEmulatorId: emu?.id || '',
        lastScannedAt: now
      };

      files.forEach((fileName, idx) => {
        const uri = `content://com.android.externalstorage.documents/tree/primary%3AROMs%2F${platformId}/document/primary%3AROMs%2F${platformId}%2F${encodeURIComponent(fileName)}`;
        seededGames.push({
          id: createRomId(platformId, `/storage/emulated/0/ROMs/${platformId}/${fileName}`),
          platformId,
          fileName,
          title: cleanRomName(fileName),
          customTitle: false,
          uri,
          path: `/storage/emulated/0/ROMs/${platformId}/${fileName}`,
          size: (256 + idx * 180) * 1024 * 1024,
          favorite: idx === 0 && ['ps2', 'psp', 'snes', 'switch'].includes(platformId),
          playCount: idx === 0 && ['ps2', 'psp', 'snes'].includes(platformId) ? 3 : 0,
          lastPlayed: idx === 0 && ['ps2', 'psp', 'snes'].includes(platformId) ? now - idx * 3600000 - (platformId.length * 100000) : 0,
          emulatorIdOverride: '',
          coreOverride: '',
          addedAt: now - idx * 60000
        });
      });
    }

    storageService.savePlatformConfigs(this.platformConfigs);
    await storageService.saveGames(seededGames);
    const seededIds = new Set(seededGames.map((g) => g.id));
    this.games = [...this.games.filter((g) => !seededIds.has(g.id)), ...seededGames];
    this.emit('games');
  }
}

export const state = new StateManager();
