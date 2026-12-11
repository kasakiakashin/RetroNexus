/**
 * main.js
 * Controlador principal da interface estilo console (ES-DE / Daijishō / Steam Big Picture)
 * com navegação 100% sincronizada entre Gamepad, Teclado e Touch.
 */

import { App as CapApp } from '@capacitor/app';
import { state } from './core/stateManager.js';
import { GamepadManager } from './core/gamepadManager.js';
import { soundFX } from './core/soundEffects.js';
import { nativeBridge } from './services/nativeBridge.js';
import { storageService } from './services/storageService.js';
import {
  raIsConfigured,
  raSupportsPlatform,
  raBadgeUrl,
  getRaProgress,
  peekRaProgress,
  getRaProfile,
  clearRaCache
} from './services/raService.js';

// ---- Referências de DOM ----
const el = {
  heroBg: document.getElementById('hero-bg'),
  heroPlatform: document.getElementById('hero-platform'),
  heroTitle: document.getElementById('hero-title'),
  heroMeta: document.getElementById('hero-meta'),
  heroEmulator: document.getElementById('hero-emulator'),
  heroPlayBtn: document.getElementById('hero-play-btn'),
  heroPlayLabel: document.getElementById('hero-play-label'),
  heroCover: document.getElementById('hero-cover'),
  heroCoverFrame: document.getElementById('hero-cover-frame'),
  heroOptionsBtn: document.getElementById('hero-options-btn'),
  platformTabs: document.getElementById('platform-tabs'),
  gameGrid: document.getElementById('game-grid'),
  emptyState: document.getElementById('empty-state'),
  searchBar: document.getElementById('search-bar'),
  searchInput: document.getElementById('quick-search-input'),
  searchClearBtn: document.getElementById('search-clear-btn'),
  gamepadStatus: document.getElementById('gamepad-status'),
  envBadge: document.getElementById('env-badge'),
  clockText: document.getElementById('clock-text'),
  battery: document.getElementById('battery-status'),
  hudBar: document.getElementById('hud-bar'),
  modalRoot: document.getElementById('modal-root'),
  toastContainer: document.getElementById('toast-container'),
  virtualPad: document.getElementById('virtual-pad')
};

// ---- Pilha de Modais & Navegação ----
// Modos possíveis: 'grid' | 'search' | 'context' | 'edit-game' | 'settings' | 'emulator-form' | 'launch-preview'
let activeModal = null;
let settingsTab = 'emulators'; // 'emulators' | 'folders' | 'scraper' | 'system'
let modalFocusIndex = 0;
let contextGameId = null;
let editingEmulatorId = null;

// ---- Helpers de Formatação ----
function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatBytes(bytes) {
  if (!bytes) return '—';
  const units = ['B', 'KB', 'MB', 'GB'];
  let n = bytes;
  let u = 0;
  while (n >= 1024 && u < units.length - 1) {
    n /= 1024;
    u++;
  }
  return `${n.toFixed(u >= 2 ? 1 : 0)} ${units[u]}`;
}

function formatRelativeTime(ts) {
  if (!ts) return 'Nunca jogado';
  const diffMin = Math.floor((Date.now() - ts) / 60000);
  if (diffMin < 1) return 'Agora mesmo';
  if (diffMin < 60) return `Há ${diffMin} min`;
  const diffH = Math.floor(diffMin / 60);
  if (diffH < 24) return `Há ${diffH}h`;
  return `Há ${Math.floor(diffH / 24)}d`;
}

function showToast(message, type = 'info') {
  const node = document.createElement('div');
  node.className = `toast toast-${type}`;
  node.textContent = message;
  el.toastContainer.appendChild(node);
  requestAnimationFrame(() => node.classList.add('show'));
  setTimeout(() => {
    node.classList.remove('show');
    setTimeout(() => node.remove(), 260);
  }, 3200);
}

// Executa operações longas (escaneamento, scraping) com tratamento de erro e trava contra
// execuções simultâneas (ex: apertar A duas vezes em "Escanear").
let busyTask = false;
async function runTask(fn, errorPrefix = 'Falha') {
  if (busyTask) {
    showToast('Espere terminar o que está rodando.', 'info');
    return undefined;
  }
  busyTask = true;
  try {
    return await fn();
  } catch (err) {
    soundFX.play('error');
    showToast(`${errorPrefix}: ${err?.message || err}`, 'error');
    return undefined;
  } finally {
    busyTask = false;
  }
}

// ---- Renderização Principal ----
function renderClock() {
  const now = new Date();
  el.clockText.textContent = now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

function renderPlatformTabs() {
  const tabs = state.getTabs();
  el.platformTabs.innerHTML = tabs
    .map((tab) => {
      const active = tab.id === state.activeTab;
      const count = state.getTabCount(tab.id);
      return `
        <button
          class="platform-tab ${active ? 'active' : ''}"
          data-tab-id="${tab.id}"
          style="--tab-accent: ${tab.color}"
        >
          <span class="tab-label">${escapeHtml(tab.short)}</span>
          ${count == null ? "" : `<span class="tab-count">${count}</span>`}
        </button>
      `;
    })
    .join('') +
    `<button class="platform-tab add-tab" data-add-platform="true" title="Adicionar console">
       <span class="add-plus">+</span><span class="tab-label">${state.getEnabledPlatforms().length ? '' : 'Adicionar console'}</span>
     </button>`;

  const activeBtn = el.platformTabs.querySelector('.platform-tab.active');
  if (activeBtn) {
    activeBtn.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
  }
}

function renderHero() {
  const game = state.getFocusedGame();
  const homeShelf = state.isHome() ? state.getHomeFocus().shelf : null;
  if (!game && homeShelf) {
    // Foco no atalho "Ver todos" de uma prateleira
    el.heroPlatform.textContent = 'Início';
    el.heroTitle.textContent = homeShelf.title;
    el.heroMeta.textContent = `${homeShelf.total} jogos  •  A abre a lista completa`;
    el.heroEmulator.innerHTML = '';
    el.heroCoverFrame.classList.add('empty');
    el.heroPlayLabel.textContent = 'Ver todos';
    el.heroPlayBtn.disabled = false;
    el.heroOptionsBtn.disabled = true;
    return;
  }
  if (!game) {
    const tab = state.getTabs().find((t) => t.id === state.activeTab);
    setBackdrop(state.getBackdropUrl(null));
    el.heroBg.style.setProperty('--hero-accent', tab?.color || '#9a9a9a');
    el.heroPlatform.textContent = tab?.name || 'RetroNexus';
    el.heroPlatform.style.setProperty('--pill-color', tab?.color || '#9a9a9a');
    const isConsoleTab = tab && !tab.special && !tab.virtual;
    el.heroTitle.textContent = state.searchQuery
      ? 'Nada encontrado'
      : isConsoleTab
        ? tab.name
        : 'Sua biblioteca';
    el.heroMeta.textContent = state.searchQuery
      ? `Busca: "${state.searchQuery}"`
      : isConsoleTab
        ? 'Nenhum jogo ainda.'
        : state.getEnabledPlatforms().length ? '' : 'Comece adicionando um console.';
    el.heroEmulator.innerHTML = '';
    el.heroCoverFrame.classList.remove('icon-cover');
    el.heroCoverFrame.classList.add('empty');
    el.heroCover.removeAttribute('src');
    el.heroPlayLabel.textContent = 'Jogar';
    el.heroPlayBtn.disabled = true;
    el.heroOptionsBtn.disabled = true;
    return;
  }

  const platform = state.getPlatform(game.platformId);
  const emu = state.resolveEmulatorForGame(game);
  const installed = emu ? state.isPackageInstalled(emu.packageName) : false;

  el.heroBg.style.setProperty('--hero-accent', platform?.color || '#9a9a9a');
  setBackdrop(state.getBackdropUrl(game));

  el.heroPlatform.textContent = platform?.name || game.platformId;
  el.heroPlatform.style.setProperty('--pill-color', platform?.color || '#9a9a9a');
  el.heroTitle.textContent = game.title;

  const coverUrl = state.getGameCover(game);
  const isIconCover = Boolean(game.isApp && coverUrl === game.iconUrl);
  el.heroCoverFrame.classList.remove('empty');
  el.heroCoverFrame.classList.toggle('icon-cover', isIconCover);
  el.heroCoverFrame.style.setProperty('--card-accent', platform?.color || '#9a9a9a');
  if (el.heroCover.getAttribute('src') !== coverUrl) el.heroCover.src = coverUrl;
  el.heroPlayLabel.textContent = game.isApp ? 'Abrir' : 'Jogar';

  const metaParts = [
    game.favorite ? '★' : null,
    game.playCount > 0 ? `Jogado ${formatRelativeTime(game.lastPlayed).toLowerCase()}` : null,
    game.isApp ? null : formatBytes(game.size),
    raHeroText(game) || null
  ].filter(Boolean);
  el.heroMeta.textContent = metaParts.join('  •  ');

  if (game.isApp) {
    // A pílula do console já diz "Jogos Android"; repetir aqui só polui
    el.heroEmulator.innerHTML = '';
  } else if (emu) {
    el.heroEmulator.innerHTML = `
      <span class="status-dot ${installed ? 'online' : 'offline'}"></span>
      <span>${escapeHtml(emu.name)}</span>
      ${installed ? '' : '<span class="emu-status-tag">não instalado</span>'}
    `;
  } else {
    el.heroEmulator.innerHTML = `
      <span class="status-dot offline"></span>
      <span>Nenhum emulador para este console</span>
    `;
  }

  el.heroPlayBtn.disabled = false;
  el.heroOptionsBtn.disabled = false;
  if (!activeModal) syncHudConfirmLabel(game);
}

// Atualiza só o rótulo do A no rodapé ("Jogar" ou "Abrir") sem redesenhar o HUD a cada passo do D-Pad
function syncHudConfirmLabel(game) {
  const label = el.hudBar.querySelector('[data-hud-action="confirm"] .hud-label');
  if (label) label.textContent = game?.isApp ? 'Abrir' : 'Jogar';
}

function renderGameGrid() {
  const games = state.getVisibleGames();

  if (games.length === 0) {
    el.gameGrid.innerHTML = '';
    el.emptyState.classList.remove('hidden');
    el.emptyState.innerHTML = renderEmptyStateHtml();
    el.emptyState.querySelector('[data-empty="add"]')?.addEventListener('click', () => openAddPlatformModal());
    el.emptyState.querySelector('[data-empty="auto"]')?.addEventListener('click', () => handleAutoSetup());
    el.emptyState.querySelector('[data-empty="consoles"]')?.addEventListener('click', () => openSettingsModal('folders'));
    el.emptyState.querySelector('[data-empty="pick"]')?.addEventListener('click', (e) =>
      runTask(async () => {
        const pid = e.currentTarget.dataset.pid;
        const res = await state.pickAndConfigureFolder(pid);
        if (res) {
          soundFX.play('confirm');
          showToast(res.count === 1 ? '1 jogo encontrado.' : `${res.count} jogos encontrados.`, 'success');
        }
      }, 'Erro ao configurar pasta')
    );
    renderHero();
    return;
  }

  el.emptyState.classList.add('hidden');

  const home = state.isHome();
  el.gameGrid.classList.toggle('home-shelves', home);
  el.gameGrid.setAttribute('role', home ? 'list' : 'grid');
  if (home) {
    renderHomeShelves();
    return;
  }

  if (state.focusedIndex >= games.length) {
    state.focusedIndex = games.length - 1;
  }

  el.gameGrid.innerHTML = games
    .map((game, idx) => gameCardHtml(game, { focused: idx === state.focusedIndex, attrs: `data-index="${idx}"` }))
    .join('');

  syncGridFocusVisual(false);
  renderHero();
}

function gameCardHtml(game, { focused = false, attrs = '' } = {}) {
      const platform = state.getPlatform(game.platformId);
      const cover = state.getGameCover(game);
      const isIconCover = game.isApp && cover === game.iconUrl;
      const isPlaceholder = cover.startsWith('data:image/svg+xml');
      return `
        <article
          class="game-card ${focused ? 'focused' : ''} ${isIconCover ? 'app-card' : ''} ${isPlaceholder ? 'placeholder-card' : ''}"
          ${attrs}
          data-game-id="${game.id}"
          style="--card-accent: ${platform?.color || '#9a9a9a'}"
          tabindex="-1"
        >
          <div class="game-cover-wrap">
            <img class="game-cover" src="${escapeHtml(cover)}" alt="${escapeHtml(game.title)}" loading="lazy" />
            <span class="card-platform-badge">${escapeHtml(platform?.short || game.platformId)}</span>
            ${game.favorite ? '<span class="card-fav-badge" title="Favorito">★</span>' : ''}
            <button class="card-more-btn" data-action="card-options" data-game-id="${game.id}" title="Opções (X)">⋯</button>
          </div>
          <div class="game-card-info">
            <h3 class="game-card-title">${escapeHtml(game.title)}</h3>
          </div>
        </article>
      `;
}

// ---- Tela Início: prateleiras horizontais (Continue jogando, Favoritos, um por console) ----
function featureCardHtml(game, attrs) {
  const platform = state.getPlatform(game.platformId);
  const cover = state.getGameCover(game);
  const hero = state.getGameHero(game);
  const isIcon = game.isApp && cover === game.iconUrl;
  const when = game.lastPlayed ? formatRelativeTime(game.lastPlayed) : 'Novo na biblioteca';
  return `
    <article class="game-card feature-card ${isIcon ? 'app-card' : ''}" ${attrs}
      style="--card-accent: ${platform?.color || '#9a9a9a'}" tabindex="-1">
      <div class="feature-art">
        ${hero && !isIcon ? `<img class="feature-bg" src="${escapeHtml(hero)}" alt="" loading="lazy" />` : ''}
        <img class="game-cover feature-cover" src="${escapeHtml(cover)}" alt="${escapeHtml(game.title)}" loading="lazy" />
      </div>
      <div class="feature-info">
        <span class="feature-kicker">${escapeHtml(platform?.short || '')} · ${escapeHtml(when)}</span>
        <h3 class="feature-title">${escapeHtml(game.title)}</h3>
      </div>
      <button class="card-more-btn" data-action="card-options" data-game-id="${game.id}" title="Opções (X)">⋯</button>
    </article>`;
}

function renderHomeShelves() {
  const shelves = state.getHomeShelves();
  const focus = state.getHomeFocus();
  el.gameGrid.innerHTML = shelves
    .map((shelf, row) => {
      const cards = shelf.games
        .map((game, col) => {
          const attrs = `data-row="${row}" data-col="${col}"`;
          return shelf.feature && col === 0
            ? featureCardHtml(game, `${attrs} data-game-id="${game.id}"`)
            : gameCardHtml(game, { attrs });
        })
        .join('');
      const more = shelf.moreTab
        ? `<button class="game-card more-card" data-row="${row}" data-col="${shelf.games.length}" data-more-tab="${shelf.moreTab}" tabindex="-1">
             <span class="more-count">${shelf.total}</span><span>Ver todos</span>
           </button>`
        : '';
      return `
        <section class="shelf" data-shelf-row="${row}" ${shelf.color ? `data-console="1" style="--shelf-accent: ${shelf.color}"` : ""} ${shelf.collection ? "data-collection=\"1\"" : ""} role="listitem">
          <h2 class="shelf-title">${escapeHtml(shelf.title)}<span class="shelf-count">${shelf.total}</span></h2>
          <div class="shelf-track">${cards}${more}</div>
        </section>`;
    })
    .join('');
  if (focus.shelf) state.homeRow = focus.row;
  syncGridFocusVisual(false);
}

// Troca só a imagem do jogo que ganhou capa (a fila de capas roda com o usuário navegando)
function refreshGameCover(gameId) {
  const game = state.games.find((g) => g.id === gameId);
  if (!game) return;
  const cover = state.getGameCover(game);
  el.gameGrid.querySelectorAll(`.game-card[data-game-id="${CSS.escape(gameId)}"]`).forEach((card) => {
    card.classList.remove('placeholder-card');
    const img = card.querySelector('img.game-cover');
    if (img) img.src = cover;
    const bg = card.querySelector('.feature-bg');
    const hero = state.getGameHero(game);
    if (card.classList.contains('feature-card') && hero && !bg) {
      card.querySelector('.feature-art')?.insertAdjacentHTML('afterbegin', `<img class="feature-bg" src="${escapeHtml(hero)}" alt="" />`);
    }
  });
  if (state.getFocusedGame()?.id === gameId) renderHero();
}

// Troca o fundo só quando a URL muda (evita reprocessar o blur a cada movimento do D-Pad)
function setBackdrop(url) {
  const next = url ? `url("${url}")` : 'none';
  if (el.heroBg.dataset.current === next) return;
  el.heroBg.dataset.current = next;
  el.heroBg.style.backgroundImage = next;
}

// Aplica as preferências de fundo (desfoque e escurecimento) como atributos no <html>
// Converte os níveis antigos (Leve/Forte, Pouco/Médio/Muito) para os valores das barras
const LEGACY_BLUR = { off: 0, light: 10, strong: 40 };
const LEGACY_DIM = { low: 25, medium: 50, high: 80 };

function getWallpaperLevels() {
  const s = state.settings;
  const blur = typeof s.wallpaperBlur === 'number' ? s.wallpaperBlur : LEGACY_BLUR[s.wallpaperBlur] ?? 40;
  const dim = typeof s.wallpaperDim === 'number' ? s.wallpaperDim : LEGACY_DIM[s.wallpaperDim] ?? 50;
  return { blur: Math.min(40, Math.max(0, blur)), dim: Math.min(100, Math.max(0, dim)) };
}

// Aplica desfoque/escurecimento como variáveis CSS (usado também na prévia ao vivo das barras)
function setWallpaperVars(blur, dim) {
  const root = document.documentElement;
  const d = dim / 100;
  root.style.setProperty('--wp-blur', `${blur}px`);
  root.style.setProperty('--wp-bright', (1 - d * 0.75).toFixed(3));
  root.style.setProperty('--scrim-a', (d * 0.5).toFixed(3));
  root.style.setProperty('--scrim-b', (0.2 + d * 0.65).toFixed(3));
  root.style.setProperty('--scrim-c', (0.5 + d * 0.48).toFixed(3));
  root.dataset.wpSharp = blur === 0 ? 'true' : 'false';
}

// ---- Tela cheia e bateria ----
// Em tela cheia as barras do Android somem, então o relógio e a bateria do app assumem;
// fora dela o app esconde os dele para não repetir o que a barra do sistema já mostra.
function applyImmersive() {
  const native = nativeBridge.isNative();
  const on = native && state.settings.immersiveMode !== false;
  document.documentElement.dataset.native = String(native);
  document.documentElement.dataset.immersive = String(on);
  if (native) nativeBridge.setImmersive(on);
}

async function initBattery() {
  if (!nativeBridge.isNative() || typeof navigator.getBattery !== 'function') return;
  try {
    const battery = await navigator.getBattery();
    const render = () => {
      const pct = Math.round(battery.level * 100);
      el.battery.classList.remove('hidden');
      el.battery.classList.toggle('charging', battery.charging);
      el.battery.classList.toggle('low', !battery.charging && pct <= 15);
      el.battery.style.setProperty('--level', `${pct}%`);
      el.battery.querySelector('.battery-pct').textContent = `${pct}%`;
      el.battery.title = battery.charging ? `Carregando, ${pct}%` : `Bateria ${pct}%`;
    };
    battery.addEventListener('levelchange', render);
    battery.addEventListener('chargingchange', render);
    render();
  } catch {
    // WebView sem a API de bateria: fica só o relógio
  }
}

function applyAppearance() {
  const { blur, dim } = getWallpaperLevels();
  setWallpaperVars(blur, dim);
  document.documentElement.dataset.wpMode = state.settings.wallpaperMode || 'game';
  renderHero();
}

function renderEmptyStateHtml() {
  if (state.searchQuery) {
    return `
      <div class="empty-card">
        <h3>Nada encontrado</h3>
        <p>B limpa a busca.</p>
      </div>`;
  }

  const plat = state.getPlatform(state.activeTab);
  if (plat && !plat.virtual) {
    const cfg = state.platformConfigs[plat.id] || {};
    return `
      <div class="empty-card">
        <h3>${escapeHtml(plat.name)}</h3>
        <p>${
          cfg.treeUri
            ? `Nenhum arquivo ${escapeHtml(state.getPlatformExtensions(plat.id).join(' '))} em <code>${escapeHtml(cfg.displayName || '')}</code>.`
            : `Onde ficam seus jogos de ${escapeHtml(plat.short)}?`
        }</p>
        <div class="empty-actions">
          <button class="btn btn-primary" data-empty="pick" data-empty-primary="true" data-pid="${plat.id}">${cfg.treeUri ? 'Trocar pasta' : 'Escolher pasta'}</button>
          <button class="btn btn-secondary" data-empty="consoles">Consoles</button>
        </div>
      </div>`;
  }

  if (state.getEnabledPlatforms().length === 0) {
    return `
      <div class="empty-card">
        <h3>Adicione seus consoles</h3>
        <p>Cada console vira uma aba. Se suas ROMs ficam numa pasta com subpastas tipo psx, ps2 e n64, escolha essa pasta e o resto é automático.</p>
        <div class="empty-actions">
          <button class="btn btn-primary" data-empty="add" data-empty-primary="true">Adicionar console</button>
          <button class="btn btn-secondary" data-empty="auto">Ler pasta ROMs</button>
        </div>
      </div>`;
  }

  return `
    <div class="empty-card">
      <h3>Nada por aqui ainda</h3>
      <p>${state.activeTab === 'favorites' ? 'Aperte X num jogo e escolha Favoritar.' : state.activeTab.startsWith('col:') ? 'Aperte X num jogo e escolha Coleções para colocar ele aqui.' : state.activeTab === 'recent' ? 'Os jogos que você abrir aparecem aqui.' : 'Escolha as pastas dos seus consoles.'}</p>
      <div class="empty-actions">
        <button class="btn btn-primary" data-empty="consoles" data-empty-primary="true">Consoles</button>
        <button class="btn btn-secondary" data-empty="add">Adicionar console</button>
      </div>
    </div>`;
}

function syncGridFocusVisual(smoothScroll = true) {
  if (state.isHome()) {
    syncHomeFocusVisual(smoothScroll);
    return;
  }
  const cards = el.gameGrid.querySelectorAll('.game-card');
  cards.forEach((card, idx) => {
    const active = idx === state.focusedIndex;
    card.classList.toggle('focused', active);
    if (active) {
      card.scrollIntoView({
        behavior: smoothScroll ? 'smooth' : 'auto',
        block: 'center',
        inline: 'center'
      });
    }
  });
  renderHero();
}

function syncHomeFocusVisual(smooth) {
  const { row, col } = state.getHomeFocus();
  el.gameGrid.querySelectorAll('.game-card.focused').forEach((c) => c.classList.remove('focused'));
  el.gameGrid.querySelectorAll('.shelf.active').forEach((s) => s.classList.remove('active'));
  const shelfEl = el.gameGrid.querySelector(`.shelf[data-shelf-row="${row}"]`);
  const card = shelfEl?.querySelector(`.game-card[data-col="${col}"]`);
  if (shelfEl && card) {
    shelfEl.classList.add('active');
    card.classList.add('focused');
    const behavior = smooth ? 'smooth' : 'auto';
    // Prateleira: alinha o card à esquerda, mantendo o anterior parcialmente visível
    const track = card.parentElement;
    const left = Math.max(0, card.offsetLeft - track.offsetLeft - 28);
    track.scrollTo({ left, behavior });
    // Tela: prateleira ativa logo abaixo do topo da área da biblioteca
    const stage = el.gameGrid.parentElement;
    const top = shelfEl.offsetTop - el.gameGrid.offsetTop - 4;
    stage.scrollTo({ top: Math.max(0, top), behavior });
  }
  renderHero();
}

function moveHomeFocus(dRow, dCol) {
  const shelves = state.getHomeShelves();
  const { row, col } = state.getHomeFocus();
  if (!shelves.length) return;
  if (dRow) {
    const next = row + dRow;
    if (next < 0 || next >= shelves.length) return;
    soundFX.play('move');
    state.setHomeFocus(next);
  } else {
    const next = col + dCol;
    if (next < 0 || next >= shelves[row].size) return;
    soundFX.play('move');
    state.setHomeFocus(row, next);
  }
}

/**
 * Calcula dinamicamente quantas colunas existem no CSS Grid para navegação precisa via D-Pad.
 */
function getGridColumnCount() {
  const cards = el.gameGrid.querySelectorAll('.game-card');
  if (cards.length < 2) return 1;
  const firstTop = cards[0].getBoundingClientRect().top;
  let cols = 0;
  for (const card of cards) {
    if (Math.abs(card.getBoundingClientRect().top - firstTop) < 10) cols++;
    else break;
  }
  return Math.max(1, cols);
}

// ---- HUD Dinâmico do Rodapé ----
function renderHud() {
  let hints = [];

  if (!activeModal) {
    hints = [
      { key: 'L1 / R1', label: 'Consoles', action: 'nextTab' },
      { key: 'A', label: state.getFocusedGame()?.isApp ? 'Abrir' : 'Jogar', action: 'confirm', accent: 'a' },
      { key: 'X', label: 'Opções', action: 'options', accent: 'x' },
      { key: 'Y', label: 'Buscar', action: 'search', accent: 'y' },
      { key: 'START', label: 'Menu', action: 'settings' }
    ];
  } else if (activeModal === 'search') {
    hints = [
      { key: '↓', label: 'Resultados', action: 'down' },
      { key: 'B', label: 'Fechar', action: 'back', accent: 'b' }
    ];
  } else if (activeModal === 'settings') {
    hints = [
      { key: 'L1 / R1', label: 'Abas', action: 'nextTab' },
      { key: 'D-Pad', label: 'Navegar', action: null },
      { key: 'A', label: 'Selecionar', action: 'confirm', accent: 'a' },
      { key: 'B', label: 'Voltar', action: 'back', accent: 'b' }
    ];
  } else {
    hints = [
      { key: 'D-Pad', label: 'Navegar', action: null },
      { key: 'A', label: 'Confirmar', action: 'confirm', accent: 'a' },
      { key: 'B', label: 'Voltar', action: 'back', accent: 'b' }
    ];
  }

  el.hudBar.innerHTML = hints
    .map(
      (h) => `
      <button class="hud-item ${h.action ? 'clickable' : ''}" data-hud-action="${h.action || ''}">
        <span class="hud-btn ${h.accent ? `btn-${h.accent}` : ''}">${h.key}</span>
        <span class="hud-label">${h.label}</span>
      </button>
    `
    )
    .join('');
}

// ---- Controle de Foco dentro de Modais ----
// Tudo que o controle pode focar dentro de um modal: botões marcados, abas de configuração,
// chips de plataforma e campos de formulário (inputs, selects, textareas).
const MODAL_NAV_SELECTOR = [
  '[data-nav-item="true"]',
  '.settings-tab',
  '.chip-check',
  'input:not([type="hidden"])',
  'select',
  'textarea'
].join(', ');

function getModalFocusables() {
  const modal = el.modalRoot.querySelector('.modal-dialog');
  if (!modal) return [];
  const all = Array.from(modal.querySelectorAll(MODAL_NAV_SELECTOR)).filter(
    (node) => !node.disabled && node.getClientRects().length > 0
  );
  // Remove elementos aninhados (ex: checkbox dentro de um <label> navegável)
  return all.filter((node) => !all.some((other) => other !== node && other.contains(node)));
}

function isEditableField(node) {
  return Boolean(
    node &&
      ((node.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'range'].includes(node.type)) ||
        node.tagName === 'TEXTAREA')
  );
}

function blurActiveField() {
  const active = document.activeElement;
  if (active && active !== document.body && ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName)) {
    active.blur();
  }
}

function updateModalFocus(index, smooth = true) {
  const items = getModalFocusables();
  if (items.length === 0) return;
  modalFocusIndex = ((index % items.length) + items.length) % items.length;
  items.forEach((item, i) => {
    const focused = i === modalFocusIndex;
    item.classList.toggle('nav-focused', focused);
    if (focused) {
      if (document.activeElement !== item) blurActiveField();
      item.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'nearest' });
    }
  });
}

/**
 * Move uma barra deslizante pelo controle. data-pad-step define o passo (padrão: 5% da faixa).
 * Dispara 'input' (prévia ao vivo) e 'change' (salvar).
 */
function nudgeRange(range, direction) {
  const min = Number(range.min || 0);
  const max = Number(range.max || 100);
  const step = Number(range.dataset.padStep || (max - min) / 20);
  const next = Math.min(max, Math.max(min, Number(range.value) + direction * step));
  if (next === Number(range.value)) return;
  range.value = String(next);
  range.dispatchEvent(new Event('input', { bubbles: true }));
  range.dispatchEvent(new Event('change', { bubbles: true }));
}

// Troca a opção de um <select> pelo controle (◀ ▶ ou A) e dispara 'change'
function cycleSelect(select, direction) {
  const count = select.options.length;
  if (count === 0) return;
  select.selectedIndex = (select.selectedIndex + direction + count) % count;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

/**
 * Ativa o item focado no modal: campo de texto recebe foco (abre o teclado),
 * select troca de opção, o resto recebe clique.
 */
function activateModalItem(target) {
  if (isEditableField(target)) {
    target.focus();
    if (typeof target.select === 'function' && target.type !== 'number') target.select();
  } else if (target.tagName === 'SELECT') {
    cycleSelect(target, 1);
  } else {
    target.click();
  }
}

function closeModal() {
  if (activeModal === 'emulator-form') {
    openSettingsModal('emulators');
    return;
  }
  if ((activeModal === 'edit-game' || activeModal === 'collections' || activeModal === 'achievements') && contextGameId) {
    openContextModal(contextGameId);
    return;
  }
  if (activeModal === 'add-platform' && addPlatformFromSettings) {
    openSettingsModal('folders');
    return;
  }
  activeModal = null;
  modalFocusIndex = 0;
  el.modalRoot.classList.remove('preview-backdrop');
  el.modalRoot.innerHTML = '';
  el.modalRoot.classList.add('hidden');
  el.searchBar.classList.add('hidden');
  renderHud();
}

// ---- Disparo de Jogo ----
// Evita abrir o mesmo jogo duas vezes quando o A é apertado em sequência
// (ou o toque duplo chega junto com o A do controle).
let launchInFlight = false;

async function handleLaunchGame(gameId) {
  if (launchInFlight) return;
  launchInFlight = true;
  try {
    soundFX.play('launch');
    const { game, emulator, result } = await state.launchGame(gameId);
    if (result.simulated) {
      openLaunchPreviewModal(game, emulator, result.payload);
    } else if (result.nativeResult?.usedFallback) {
      showToast(`${emulator.name} abriu, mas sem carregar o jogo. Confira a Activity nas configurações do emulador.`, 'error');
    } else if (!game.isApp) {
      showToast(`Abrindo ${game.title} no ${emulator.name}`, 'info');
    }
  } catch (err) {
    soundFX.play('error');
    showToast(err.message || 'Não foi possível abrir o emulador.', 'error');
  } finally {
    // O Android leva um instante para trocar de app; segura novos disparos nesse meio-tempo
    setTimeout(() => {
      launchInFlight = false;
    }, 800);
  }
}

function openLaunchPreviewModal(game, emulator, payload) {
  activeModal = 'launch-preview';
  modalFocusIndex = 0;
  const installed = emulator.isAppLauncher || state.isPackageInstalled(emulator.packageName);

  const extrasHtml = payload.extras.length
    ? payload.extras
        .map((ex) => `<li><code>${escapeHtml(ex.key)}</code> <span class="tag">${escapeHtml(ex.type)}</span> = <code>${escapeHtml(JSON.stringify(ex.value))}</code></li>`)
        .join('')
    : '<li class="muted">Nenhum extra adicional</li>';

  el.modalRoot.classList.remove('hidden');
  el.modalRoot.innerHTML = `
    <div class="modal-backdrop" data-close-modal="true"></div>
    <div class="modal-dialog modal-md">
      <header class="modal-header">
        <div>
          <span class="modal-kicker">Prévia no navegador</span>
          <h2>${escapeHtml(game.title)}</h2>
        </div>
        <button class="icon-close" data-close-modal="true">✕</button>
      </header>
      <div class="modal-body">
        <div class="intent-banner ${installed ? 'ok' : 'warn'}">
          <strong>${escapeHtml(emulator.name)}</strong> (${escapeHtml(emulator.packageName)})
          <span>${installed ? 'marcado como instalado' : 'marcado como ausente'}</span>
        </div>
        <div class="intent-details">
          <div><label>Action</label><code>${escapeHtml(payload.action)}</code></div>
          <div><label>Component / Activity</label><code>${escapeHtml(payload.activity || 'Fallback: getLaunchIntentForPackage()')}</code></div>
          <div><label>Data URI</label><code>${escapeHtml(payload.dataUri || (payload.extras.length ? '(via Extra)' : '—'))}</code></div>
          <div><label>Flags</label><code>${escapeHtml(payload.flags.join(' | '))}</code></div>
          <div>
            <label>Extras</label>
            <ul class="extras-list">${extrasHtml}</ul>
          </div>
        </div>
        <p class="helper-text">No celular, esta é a Intent enviada ao emulador.</p>
      </div>
      <footer class="modal-footer">
        <button class="btn btn-primary" data-nav-item="true" data-close-modal="true">Fechar</button>
      </footer>
    </div>
  `;
  updateModalFocus(0, false);
  renderHud();
}

// ---- Modal de Opções do Jogo (Botão X) ----
function openContextModal(gameId, focusIndex = 0) {
  const game = state.games.find((g) => g.id === gameId);
  if (!game) return;
  contextGameId = gameId;
  activeModal = 'context';
  modalFocusIndex = 0;

  const platform = state.getPlatform(game.platformId);
  const currentEmu = state.resolveEmulatorForGame(game);
  const compatibleEmus = state.getEmulatorsForPlatform(game.platformId);
  const allEmus = [
    ...compatibleEmus,
    ...state.emulators.filter((e) => !compatibleEmus.some((c) => c.id === e.id))
  ];

  el.modalRoot.classList.remove('hidden');
  el.modalRoot.innerHTML = `
    <div class="modal-backdrop" data-close-modal="true"></div>
    <div class="modal-dialog modal-sm">
      <header class="modal-header">
        <div>
          <span class="modal-kicker">${escapeHtml(platform?.name || game.platformId)}</span>
          <h2>${escapeHtml(game.title)}</h2>
        </div>
        <button class="icon-close" data-close-modal="true">✕</button>
      </header>
      <div class="modal-body context-list">
        <button class="context-item primary" data-nav-item="true" data-ctx="play">
          <span>${game.isApp ? 'Abrir' : 'Jogar'}</span>
          <small>${escapeHtml(game.isApp ? '' : currentEmu?.name || 'Sem emulador')}</small>
        </button>
        <button class="context-item" data-nav-item="true" data-ctx="favorite">
          <span>${game.favorite ? 'Tirar dos favoritos' : 'Favoritar'}</span>
          <small>${game.favorite ? '★' : '☆'}</small>
        </button>
        <button class="context-item" data-nav-item="true" data-ctx="collections">
          <span>Coleções</span>
          <small>${escapeHtml(collectionsSummary(game.id))}</small>
        </button>
        ${
          !game.isApp && raIsConfigured(state.settings) && raSupportsPlatform(game.platformId)
            ? `<button class="context-item" data-nav-item="true" data-ctx="achievements">
          <span>Conquistas</span>
          <small>RetroAchievements</small>
        </button>`
            : ''
        }
        <button class="context-item" data-nav-item="true" data-ctx="edit">
          <span>Editar nome e capa</span>
          <small></small>
        </button>
        ${
          game.isApp
            ? `
        <button class="context-item" data-nav-item="true" data-ctx="app-info">
          <span>Informações do app</span>
          <small>Desinstalar, permissões</small>
        </button>`
            : `
        <button class="context-item" data-nav-item="true" data-ctx="scrape">
          <span>Buscar capa</span>
          <small>Libretro e Wikipédia</small>
        </button>`
        }

        ${game.isApp ? '' : `<div class="context-field">
          <label for="ctx-emu-select">Emulador deste jogo</label>
          <select id="ctx-emu-select" class="input" data-nav-item="true">
            <option value="">Padrão do console (${escapeHtml(state.resolveEmulatorForGame({ ...game, emulatorIdOverride: '' })?.name || 'nenhum')})</option>
            ${allEmus
              .map(
                (e) =>
                  `<option value="${e.id}" ${game.emulatorIdOverride === e.id ? 'selected' : ''}>${escapeHtml(e.name)} ${state.isPackageInstalled(e.packageName) ? '●' : '○'}</option>`
              )
              .join('')}
          </select>
        </div>`}

        ${
          !game.isApp && currentEmu?.packageName?.includes('retroarch')
            ? `
            <div class="context-field">
              <label for="ctx-core-input">Núcleo do RetroArch</label>
              <input id="ctx-core-input" class="input" value="${escapeHtml(game.coreOverride || currentEmu.cores?.[game.platformId] || '')}" placeholder="ex: swanstation_libretro_android.so" />
            </div>
          `
            : ''
        }

        <button class="context-item danger" data-nav-item="true" data-ctx="remove">
          <span>${game.isApp ? 'Ocultar' : 'Remover da biblioteca'}</span>
          <small>${game.isApp ? 'O app continua instalado' : 'O arquivo não é apagado'}</small>
        </button>
      </div>
    </div>
  `;

  el.modalRoot.querySelector('#ctx-emu-select')?.addEventListener('change', async (e) => {
    // Sem aviso aqui: com ◀ ▶ o controle passa por várias opções e cada uma geraria um toast
    await state.updateGame(game.id, { emulatorIdOverride: e.target.value });
    openContextModal(game.id, modalFocusIndex);
  });

  el.modalRoot.querySelector('#ctx-core-input')?.addEventListener('change', async (e) => {
    await state.updateGame(game.id, { coreOverride: e.target.value.trim() });
    showToast('Núcleo salvo.', 'success');
  });

  el.modalRoot.querySelectorAll('[data-ctx]').forEach((btn) => {
    btn.addEventListener('click', () => handleContextAction(btn.dataset.ctx, game.id));
  });

  updateModalFocus(focusIndex, false);
  renderHud();
}

async function handleContextAction(action, gameId) {
  if (action === 'play') {
    closeModal();
    await handleLaunchGame(gameId);
  } else if (action === 'favorite') {
    const updated = await state.toggleFavorite(gameId);
    soundFX.play('confirm');
    showToast(updated.favorite ? 'Nos favoritos' : 'Fora dos favoritos', 'info');
    openContextModal(gameId, modalFocusIndex);
  } else if (action === 'edit') {
    openEditGameModal(gameId);
  } else if (action === 'collections') {
    openCollectionsModal(gameId);
  } else if (action === 'achievements') {
    openAchievementsModal(gameId);
  } else if (action === 'scrape') {
    await runTask(async () => {
      showToast('Procurando capa…', 'info');
      const res = await state.scrapeGameArtwork(gameId);
      if (res) {
        soundFX.play('confirm');
        showToast(`Capa encontrada (${res.provider}).`, 'success');
      } else {
        soundFX.play('error');
        showToast('Não achei capa para esse nome. Dá para escolher uma em "Editar nome e capa".', 'error');
      }
    }, 'Erro ao buscar capa');
  } else if (action === 'app-info') {
    const game = state.games.find((g) => g.id === gameId);
    const opened = await nativeBridge.openAppSettings(game?.packageName).catch((err) => {
      showToast(err?.message || 'Não foi possível abrir as informações do app.', 'error');
      return null;
    });
    if (opened === false) showToast('No celular, isto abre a tela "Informações do app".', 'info');
  } else if (action === 'remove') {
    const game = state.games.find((g) => g.id === gameId);
    await state.removeGame(gameId);
    soundFX.play('back');
    showToast(
      game?.isApp
        ? `${game.title} ocultado. Dá para mostrar de novo em Configurações › Sistema.`
        : 'Removido. Ele não volta nos próximos escaneamentos (dá para restaurar em Consoles).',
      'info'
    );
    closeModal();
  }
}

// ---- Coleções ----
function collectionsSummary(gameId) {
  const names = state.getCollections().filter((c) => c.gameIds.includes(gameId)).map((c) => c.name);
  if (names.length === 0) return state.getCollections().length ? 'Em nenhuma' : 'Criar a primeira';
  return names.length <= 2 ? names.join(', ') : `${names.length} coleções`;
}

function openCollectionsModal(gameId, focusIndex = 0) {
  const game = state.games.find((g) => g.id === gameId);
  if (!game) return;
  contextGameId = gameId;
  activeModal = 'collections';
  modalFocusIndex = 0;
  const cols = state.getCollections();

  el.modalRoot.classList.remove('hidden');
  el.modalRoot.innerHTML = `
    <div class="modal-backdrop" data-close-modal="true"></div>
    <div class="modal-dialog modal-sm">
      <header class="modal-header">
        <div>
          <span class="modal-kicker">Coleções</span>
          <h2>${escapeHtml(game.title)}</h2>
        </div>
        <button class="icon-close" data-close-modal="true">✕</button>
      </header>
      <div class="modal-body context-list">
        ${cols
          .map(
            (c) => `
          <label class="toggle-row" data-nav-item="true">
            <input type="checkbox" data-col-toggle="${c.id}" ${c.gameIds.includes(game.id) ? 'checked' : ''} />
            <span>${escapeHtml(c.name)}</span>
            <small class="muted">${state.getTabCount(`col:${c.id}`)}</small>
          </label>`
          )
          .join('')}
        ${cols.length ? '' : '<p class="muted">Coleções são listas suas, como "RPGs" ou "Para jogar com amigos". Cada uma vira uma aba e uma prateleira no Início.</p>'}
        <div class="new-collection">
          <input id="new-col-name" class="input" maxlength="40" placeholder="Nova coleção" data-nav-item="true" />
          <button class="btn btn-primary" id="btn-new-col" data-nav-item="true">Criar</button>
        </div>
      </div>
    </div>
  `;

  el.modalRoot.querySelectorAll('[data-col-toggle]').forEach((input) =>
    input.addEventListener('change', () => {
      state.setGameInCollection(input.dataset.colToggle, game.id, input.checked);
      soundFX.play('confirm');
    })
  );

  const create = () => {
    const name = document.getElementById('new-col-name').value;
    const col = state.createCollection(name, game.id);
    if (!col) {
      showToast('Dê um nome para a coleção.', 'error');
      return;
    }
    soundFX.play('confirm');
    showToast(`${game.title} está em "${col.name}".`, 'success');
    openCollectionsModal(game.id, cols.length);
  };
  document.getElementById('btn-new-col').addEventListener('click', create);
  document.getElementById('new-col-name').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') create();
  });

  updateModalFocus(focusIndex, false);
  renderHud();
}

// ---- Conquistas (RetroAchievements) ----
function formatRaDate(str) {
  const d = new Date(str.replace(' ', 'T') + 'Z');
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('pt-BR');
}

function openAchievementsModal(gameId) {
  const game = state.games.find((g) => g.id === gameId);
  if (!game) return;
  contextGameId = gameId;
  activeModal = 'achievements';
  modalFocusIndex = 0;

  el.modalRoot.classList.remove('hidden');
  el.modalRoot.innerHTML = `
    <div class="modal-backdrop" data-close-modal="true"></div>
    <div class="modal-dialog modal-md">
      <header class="modal-header">
        <div>
          <span class="modal-kicker">Conquistas</span>
          <h2>${escapeHtml(game.title)}</h2>
        </div>
        <button class="icon-close" data-close-modal="true">✕</button>
      </header>
      <div class="modal-body" id="ra-body"><p class="muted">Carregando…</p></div>
    </div>
  `;
  renderHud();

  getRaProgress(game, state.settings, { fresh: true })
    .then((p) => {
      const body = document.getElementById('ra-body');
      if (!body || activeModal !== 'achievements' || contextGameId !== gameId) return;
      if (!p) {
        body.innerHTML = `<p class="muted">Não achei esse jogo no RetroAchievements. O nome precisa ser parecido com o do site (dá para mudar em "Editar nome e capa").</p>`;
        return;
      }
      const pct = p.total ? Math.round((p.earned / p.total) * 100) : 0;
      body.innerHTML = `
        <div class="ra-summary">
          <div class="ra-numbers">
            <strong>${p.earned} de ${p.total}</strong>
            <span>${p.points} de ${p.totalPoints} pontos</span>
          </div>
          <div class="ra-bar"><span style="width:${pct}%"></span></div>
        </div>
        <ul class="ra-list">
          ${p.achievements
            .map(
              (a) => `
            <li class="ra-item ${a.earnedAt ? 'earned' : ''}" data-nav-item="true" tabindex="-1">
              <img src="${escapeHtml(raBadgeUrl(a.badge, Boolean(a.earnedAt)))}" alt="" loading="lazy" />
              <div class="ra-text">
                <strong>${escapeHtml(a.title)}</strong>
                <span>${escapeHtml(a.description)}</span>
              </div>
              <div class="ra-meta">
                <span class="ra-points">${a.points}</span>
                ${a.earnedAt ? `<small>${a.hardcore ? 'Hardcore · ' : ''}${formatRaDate(a.earnedAt)}</small>` : ''}
              </div>
            </li>`
            )
            .join('')}
        </ul>`;
      updateModalFocus(0, false);
    })
    .catch((err) => {
      const body = document.getElementById('ra-body');
      if (body) body.innerHTML = `<p class="muted">${escapeHtml(err?.message || 'Não foi possível falar com o RetroAchievements.')}</p>`;
    });
}

// Progresso no painel do jogo: usa o cache na hora e só busca na rede depois que o foco para
let raHeroTimer = null;
function raHeroText(game) {
  if (!game || game.isApp || !raIsConfigured(state.settings) || !raSupportsPlatform(game.platformId)) return '';
  const cached = peekRaProgress(game, state.settings);
  if (cached) return `🏆 ${cached.earned}/${cached.total}`;
  if (cached === undefined) {
    clearTimeout(raHeroTimer);
    raHeroTimer = setTimeout(() => {
      getRaProgress(game, state.settings)
        .then(() => {
          if (state.getFocusedGame()?.id === game.id) renderHero();
        })
        .catch(() => {});
    }, 600);
  }
  return '';
}

function openEditGameModal(gameId) {
  const game = state.games.find((g) => g.id === gameId);
  if (!game) return;
  activeModal = 'edit-game';
  modalFocusIndex = 0;
  const art = state.artworkMap[game.id] || {};

  el.modalRoot.classList.remove('hidden');
  el.modalRoot.innerHTML = `
    <div class="modal-backdrop" data-close-modal="true"></div>
    <div class="modal-dialog modal-md">
      <header class="modal-header">
        <div>
          <span class="modal-kicker">${escapeHtml(state.getPlatform(game.platformId)?.name || '')}</span>
          <h2>Editar</h2>
        </div>
        <button class="icon-close" data-close-modal="true" aria-label="Fechar">✕</button>
      </header>
      <div class="modal-body form-grid">
        <div class="edit-cover-preview">
          <img id="edit-cover-img" src="${escapeHtml(state.getGameCover(game))}" alt="Capa" />
          <div class="edit-cover-actions">
            <button type="button" class="btn btn-secondary" data-nav-item="true" id="btn-pick-local-cover">Escolher imagem</button>
            ${game.isApp ? '' : '<button type="button" class="btn btn-secondary" data-nav-item="true" id="btn-fetch-online-cover">Buscar na internet</button>'}
          </div>
        </div>

        <label class="field">
          <span>Nome</span>
          <input id="edit-game-title" class="input" value="${escapeHtml(game.title)}" />
        </label>

        <label class="field">
          <span>Link da capa</span>
          <input id="edit-cover-url" class="input" value="${escapeHtml(art.coverUrl || '')}" placeholder="https://…" />
        </label>

        <label class="field">
          <span>Link do fundo</span>
          <input id="edit-hero-url" class="input" value="${escapeHtml(art.heroUrl || '')}" placeholder="Vazio = usa a capa" />
        </label>

        <div class="readonly-meta">
          ${
            game.isApp
              ? `<span>Pacote: <code>${escapeHtml(game.packageName)}</code></span>`
              : `<span>Arquivo: <code>${escapeHtml(game.fileName)}</code></span>
                 <span>Caminho: <code>${escapeHtml(game.path || game.uri)}</code></span>`
          }
        </div>
      </div>
      <footer class="modal-footer">
        <button class="btn btn-ghost" data-nav-item="true" data-close-modal="true">Cancelar</button>
        <button class="btn btn-primary" data-nav-item="true" id="btn-save-game-meta">Salvar</button>
      </footer>
    </div>
  `;

  document.getElementById('btn-pick-local-cover')?.addEventListener('click', () =>
    runTask(async () => {
      const dataUrl = await nativeBridge.pickImageFile();
      if (!dataUrl) return;
      document.getElementById('edit-cover-url').value = dataUrl;
      document.getElementById('edit-cover-img').src = dataUrl;
    }, 'Erro ao abrir imagem')
  );

  // Busca usa o título digitado, mas só preenche os campos: nada é salvo antes de "Salvar"
  document.getElementById('btn-fetch-online-cover')?.addEventListener('click', () =>
    runTask(async () => {
      showToast('Procurando capa…', 'info');
      const titleInput = document.getElementById('edit-game-title').value.trim() || game.title;
      const res = await state.findGameArtwork(game, titleInput);
      if (res) {
        document.getElementById('edit-cover-url').value = res.coverUrl;
        document.getElementById('edit-hero-url').value = res.heroUrl;
        document.getElementById('edit-cover-img').src = res.coverUrl;
        showToast(`Achei uma capa (${res.provider}). Salve para aplicar.`, 'success');
      } else {
        showToast('Nada encontrado com esse nome.', 'error');
      }
    }, 'Erro ao buscar capa')
  );

  document.getElementById('btn-save-game-meta')?.addEventListener('click', async () => {
    const newTitle = document.getElementById('edit-game-title').value.trim() || game.title;
    const coverUrl = document.getElementById('edit-cover-url').value.trim();
    const heroUrl = document.getElementById('edit-hero-url').value.trim();

    if (newTitle !== game.title) {
      await state.updateGame(game.id, { title: newTitle, customTitle: true });
    }
    if (coverUrl !== (art.coverUrl || '') || heroUrl !== (art.heroUrl || '')) {
      if (coverUrl || heroUrl) {
        await state.setGameArtwork(game.id, coverUrl, heroUrl);
      } else {
        // Campos vazios: volta para a capa procedural
        await state.clearGameArtwork(game.id);
      }
    }
    if (newTitle !== game.title && !coverUrl && !art.coverUrl) state.retryArtwork(game.id);
    soundFX.play('confirm');
    showToast('Salvo.', 'success');
    closeModal();
  });

  updateModalFocus(0, false);
  renderHud();
}

// ---- Painel de Configurações & Gerenciador de Emuladores (Start / Select) ----
const SETTINGS_TABS = [
  ['emulators', 'Emuladores'],
  ['folders', 'Consoles'],
  ['home', 'Início'],
  ['scraper', 'Capas'],
  ['achievements', 'Conquistas'],
  ['visual', 'Visual'],
  ['system', 'Sistema']
];

function openSettingsModal(initialTab = settingsTab) {
  const alreadyOpen = activeModal === 'settings' && document.getElementById('settings-content');
  activeModal = 'settings';
  settingsTab = initialTab;
  modalFocusIndex = 0;

  // Trocar de aba com o painel já aberto só troca o conteúdo: recriar o modal inteiro
  // repetia a animação de entrada e o fundo piscava a cada L1/R1.
  if (alreadyOpen) {
    el.modalRoot.querySelectorAll('[data-stab]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.stab === settingsTab);
    });
    document.getElementById('settings-content').scrollTop = 0;
    renderSettingsTabContent();
    focusModalItem(`[data-stab="${settingsTab}"]`);
    return;
  }

  el.modalRoot.classList.remove('hidden');
  el.modalRoot.innerHTML = `
    <div class="modal-backdrop" data-close-modal="true"></div>
    <div class="modal-dialog modal-lg">
      <header class="modal-header">
        <h2>Configurações</h2>
        <button class="icon-close" data-close-modal="true" aria-label="Fechar">✕</button>
      </header>

      <nav class="settings-tabs">
        ${SETTINGS_TABS.map(
          ([id, label]) => `<button class="settings-tab ${settingsTab === id ? 'active' : ''}" data-stab="${id}">${label}</button>`
        ).join('')}
      </nav>

      <div class="modal-body settings-body" id="settings-content"></div>
    </div>
  `;

  el.modalRoot.querySelectorAll('[data-stab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.stab === settingsTab) return;
      soundFX.play('tab');
      openSettingsModal(btn.dataset.stab);
    });
  });

  renderSettingsTabContent();
  focusModalItem(`[data-stab="${settingsTab}"]`);
  renderHud();
}

function renderSettingsTabContent() {
  el.modalRoot.classList.toggle('preview-backdrop', activeModal === 'settings' && settingsTab === 'visual');
  const container = document.getElementById('settings-content');
  if (!container) return;

  if (settingsTab === 'emulators') {
    const isNative = nativeBridge.isNative();
    container.innerHTML = `
      <div class="section-toolbar">
        <div>
          <strong>${state.emulators.filter((e) => state.isPackageInstalled(e.packageName)).length} de ${state.emulators.length} instalados</strong>
          <small class="muted">${isNative ? 'Instalou um emulador agora? Toque em Verificar.' : 'No navegador, toque no selo para marcar como instalado ou não.'}</small>
        </div>
        <div class="toolbar-actions">
          <button class="btn btn-secondary" data-nav-item="true" id="btn-refresh-pkgs">Verificar</button>
          <button class="btn btn-primary" data-nav-item="true" id="btn-add-emu">+ Novo emulador</button>
        </div>
      </div>

      <div class="emu-list">
        ${state.emulators
          .map((emu) => {
            const installed = state.isPackageInstalled(emu.packageName);
            const platTags = (emu.platforms || [])
              .map((pid) => state.getPlatform(pid)?.short || pid)
              .join(', ');
            return `
              <div class="emu-row">
                <div class="emu-row-main">
                  <div class="emu-row-title">
                    <strong>${escapeHtml(emu.name)}</strong>
                    ${emu.isCustom ? '<span class="pill pill-custom">Seu</span>' : ''}
                    <button
                      type="button"
                      class="status-pill ${installed ? 'installed' : 'missing'}"
                      data-toggle-mock="${escapeHtml(emu.packageName)}"
                      ${isNative ? 'tabindex="-1"' : 'title="Alternar"'}
                    >
                      ${installed ? 'Instalado' : 'Não instalado'}
                    </button>
                  </div>
                  <div class="emu-row-meta">
                    <code>${escapeHtml(emu.packageName)}</code>
                    <span>Consoles: ${escapeHtml(platTags || '—')}</span>
                  </div>
                </div>
                <div class="emu-row-actions">
                  <button class="btn btn-sm btn-secondary" data-nav-item="true" data-edit-emu="${emu.id}">Editar</button>
                  ${emu.isCustom ? `<button class="btn btn-sm btn-danger" data-nav-item="true" data-del-emu="${emu.id}">Excluir</button>` : ''}
                </div>
              </div>
            `;
          })
          .join('')}
      </div>
    `;

    container.querySelector('#btn-add-emu')?.addEventListener('click', () => openEmulatorFormModal(null));
    container.querySelector('#btn-refresh-pkgs')?.addEventListener('click', () =>
      runTask(async () => {
        await state.refreshInstalledStatus();
        soundFX.play('confirm');
        renderSettingsTabContent();
        focusModalItem('#btn-refresh-pkgs');
      }, 'Erro ao verificar emuladores')
    );
    container.querySelectorAll('[data-edit-emu]').forEach((b) =>
      b.addEventListener('click', () => openEmulatorFormModal(b.dataset.editEmu))
    );
    container.querySelectorAll('[data-del-emu]').forEach((b) =>
      b.addEventListener('click', () => {
        if (!armButton(b, 'Confirmar')) return;
        runTask(async () => {
          await state.deleteEmulator(b.dataset.delEmu);
          showToast('Emulador excluído.', 'info');
          renderSettingsTabContent();
        }, 'Erro ao excluir emulador');
      })
    );
    container.querySelectorAll('[data-toggle-mock]').forEach((b) =>
      b.addEventListener('click', async () => {
        if (nativeBridge.isNative()) return;
        await state.toggleMockInstalled(b.dataset.toggleMock);
        renderSettingsTabContent();
        renderHero();
      })
    );
  } else if (settingsTab === 'folders') {
    container.innerHTML = `
      <div class="section-toolbar">
        <div>
          <strong>Seus consoles</strong>
          <small class="muted">Cada console vira uma aba na tela inicial.</small>
        </div>
        <div class="toolbar-actions">
          <button class="btn btn-primary" data-nav-item="true" id="btn-add-platform">+ Console</button>
          <button class="btn btn-secondary" data-nav-item="true" id="btn-auto-setup" title="Escolha a pasta ROMs e cada subpasta (psx, snes, n3ds…) vira um console">Ler pasta ROMs</button>
          <button class="btn btn-secondary" data-nav-item="true" id="btn-scan-all">Escanear tudo</button>
        </div>
      </div>

      <div class="folder-list">
        ${state.getEnabledPlatforms().length === 0 ? '<p class="muted folder-empty">Nenhum console ainda. Adicione um por um ou aponte a pasta ROMs e deixe o app reconhecer as subpastas.</p>' : ''}
        ${state.getEnabledPlatforms()
          .map((plat, platIdx, enabledList) => {
            const cfg = state.platformConfigs[plat.id] || {};
            const emus = state.getEmulatorsForPlatform(plat.id);
            const count = state.getTabCount(plat.id);
            const exts = (cfg.extensions || plat.extensions).join(', ');
            return `
              <div class="folder-row" style="--row-accent: ${plat.color}">
                <div class="folder-head">
                  <span class="plat-chip">${escapeHtml(plat.short)}</span>
                  <div class="folder-title">
                    <strong>${escapeHtml(plat.name)}</strong>
                    <small>${count === 1 ? '1 jogo' : `${count} jogos`} · ${cfg.displayName ? `<code>${escapeHtml(cfg.displayName)}</code>` : 'sem pasta'}</small>
                  </div>
                  <div class="folder-btns">
                    <button class="btn btn-sm btn-secondary" data-nav-item="true" data-pick-folder="${plat.id}">Pasta</button>
                    <button class="btn btn-sm btn-primary" data-nav-item="true" data-scan-plat="${plat.id}" ${cfg.treeUri ? '' : 'disabled'}>Escanear</button>
                    ${
                      cfg.excludedIds?.length
                        ? `<button class="btn btn-sm btn-ghost" data-nav-item="true" data-restore-plat="${plat.id}" title="Mostrar de novo os jogos removidos">Restaurar ${cfg.excludedIds.length}</button>`
                        : ''
                    }
                    <button class="btn btn-sm btn-ghost" data-nav-item="true" data-move-plat="${plat.id}" data-dir="-1" title="Mover a aba para a esquerda" ${platIdx === 0 ? 'disabled' : ''}>◀</button>
                    <button class="btn btn-sm btn-ghost" data-nav-item="true" data-move-plat="${plat.id}" data-dir="1" title="Mover a aba para a direita" ${platIdx === enabledList.length - 1 ? 'disabled' : ''}>▶</button>
                    <button class="btn btn-sm btn-danger" data-nav-item="true" data-remove-plat="${plat.id}">Remover</button>
                  </div>
                </div>
                <div class="folder-controls">
                  <label>
                    <span>Emulador</span>
                    <select class="input input-sm" data-default-emu="${plat.id}">
                      <option value="">Automático (o primeiro instalado)</option>
                      ${emus
                        .map(
                          (e) =>
                            `<option value="${e.id}" ${cfg.defaultEmulatorId === e.id ? 'selected' : ''}>${escapeHtml(e.name)} ${state.isPackageInstalled(e.packageName) ? '●' : '○'}</option>`
                        )
                        .join('')}
                    </select>
                  </label>
                  <label>
                    <span>Extensões</span>
                    <input class="input input-sm" data-plat-exts="${plat.id}" value="${escapeHtml(exts)}" />
                  </label>
                </div>
              </div>
            `;
          })
          .join('')}
      </div>
    `;

    container.querySelector('#btn-scan-all')?.addEventListener('click', () =>
      runTask(async () => {
        showToast('Escaneando…', 'info');
        const { total, errors } = await state.scanAllConfiguredPlatforms();
        soundFX.play(errors.length ? 'error' : 'confirm');
        showToast(`${total} jogos na biblioteca.`, 'success');
        for (const e of errors) showToast(`${e.platformId.toUpperCase()}: ${e.message}`, 'error');
        renderSettingsTabContent();
      }, 'Erro ao escanear')
    );

    container.querySelector('#btn-auto-setup')?.addEventListener('click', () => handleAutoSetup());
    container.querySelector('#btn-add-platform')?.addEventListener('click', () => openAddPlatformModal({ fromSettings: true }));

    container.querySelectorAll('[data-move-plat]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const pid = btn.dataset.movePlat;
        const dir = btn.dataset.dir;
        if (state.movePlatform(pid, Number(dir))) {
          soundFX.play('move');
          renderSettingsTabContent();
          // Mantém o foco do controle no mesmo botão da linha que andou
          focusModalItem(`[data-move-plat="${pid}"][data-dir="${dir}"]:not(:disabled)`, `[data-remove-plat="${pid}"]`);
        }
      })
    );

    container.querySelectorAll('[data-remove-plat]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const pid = btn.dataset.removePlat;
        const plat = state.getPlatform(pid);
        if (!armButton(btn, `Remover ${plat?.short}?`)) return;
        runTask(async () => {
          await state.removePlatform(pid);
          soundFX.play('back');
          showToast(`${plat?.short} saiu das abas. Nenhum arquivo foi apagado.`, 'info');
          renderSettingsTabContent();
          focusModalItem('#btn-add-platform');
        }, 'Erro ao remover console');
      })
    );

    container.querySelectorAll('[data-pick-folder]').forEach((btn) =>
      btn.addEventListener('click', () =>
        runTask(async () => {
          const pid = btn.dataset.pickFolder;
          const res = await state.pickAndConfigureFolder(pid);
          if (res) {
            soundFX.play('confirm');
            showToast(res.count === 1 ? '1 jogo encontrado.' : `${res.count} jogos encontrados.`, 'success');
            renderSettingsTabContent();
          }
        }, 'Erro ao configurar pasta')
      )
    );

    container.querySelectorAll('[data-scan-plat]').forEach((btn) =>
      btn.addEventListener('click', () =>
        runTask(async () => {
          const pid = btn.dataset.scanPlat;
          const count = await state.scanPlatform(pid);
          soundFX.play('confirm');
          showToast(`${state.getPlatform(pid)?.short}: ${count} jogos.`, 'success');
          renderSettingsTabContent();
        }, 'Erro ao escanear')
      )
    );

    container.querySelectorAll('[data-restore-plat]').forEach((btn) =>
      btn.addEventListener('click', () =>
        runTask(async () => {
          const pid = btn.dataset.restorePlat;
          state.restoreRemovedGames(pid);
          const count = await state.scanPlatform(pid);
          soundFX.play('confirm');
          showToast(`Restaurados. ${state.getPlatform(pid)?.short} tem ${count} jogos.`, 'success');
          renderSettingsTabContent();
        }, 'Erro ao restaurar jogos')
      )
    );

    container.querySelectorAll('[data-default-emu]').forEach((sel) =>
      sel.addEventListener('change', (e) => {
        state.updatePlatformConfig(sel.dataset.defaultEmu, { defaultEmulatorId: e.target.value });
        
      })
    );

    container.querySelectorAll('[data-plat-exts]').forEach((inp) =>
      inp.addEventListener('change', (e) => {
        const list = e.target.value
          .split(',')
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean)
          .map((s) => (s.startsWith('.') ? s : `.${s}`));
        state.updatePlatformConfig(inp.dataset.platExts, { extensions: list });
        showToast('Extensões salvas. Escaneie de novo para aplicar.', 'info');
      })
    );
  } else if (settingsTab === 'home') {
    const catalog = state.getHomeShelfCatalog();
    const cols = state.getCollections();
    container.innerHTML = `
      <div class="section-toolbar">
        <div>
          <strong>Prateleiras do Início</strong>
          <small class="muted">Mude a ordem e esconda o que não usa. Prateleira vazia não aparece.</small>
        </div>
        <button class="btn btn-secondary" data-nav-item="true" id="btn-reset-home">Ordem padrão</button>
      </div>
      <div class="shelf-config">
        ${catalog
          .map(
            (sh, i) => `
          <div class="shelf-config-row ${sh.hidden ? 'is-hidden' : ''}">
            <div class="shelf-config-name">
              <strong>${escapeHtml(sh.title)}</strong>
              <small>${sh.total === 1 ? '1 jogo' : `${sh.total} jogos`}${sh.hidden ? ' · escondida' : ''}</small>
            </div>
            <button class="btn btn-sm btn-ghost" data-nav-item="true" data-shelf-move="${escapeHtml(sh.id)}" data-dir="-1" ${i === 0 ? 'disabled' : ''} title="Subir">▲</button>
            <button class="btn btn-sm btn-ghost" data-nav-item="true" data-shelf-move="${escapeHtml(sh.id)}" data-dir="1" ${i === catalog.length - 1 ? 'disabled' : ''} title="Descer">▼</button>
            <button class="btn btn-sm ${sh.hidden ? 'btn-primary' : 'btn-secondary'}" data-nav-item="true" data-shelf-hide="${escapeHtml(sh.id)}">${sh.hidden ? 'Mostrar' : 'Esconder'}</button>
          </div>`
          )
          .join('')}
      </div>

      <div class="form-section-title">Coleções</div>
      <div class="shelf-config">
        ${cols.length ? '' : '<p class="muted">Nenhuma ainda. Aperte X num jogo e escolha Coleções, ou crie uma aqui.</p>'}
        ${cols
          .map(
            (c) => `
          <div class="shelf-config-row">
            <input class="input input-sm" data-col-name="${c.id}" value="${escapeHtml(c.name)}" maxlength="40" data-nav-item="true" />
            <small class="muted col-count">${state.getTabCount(`col:${c.id}`)} jogos</small>
            <button class="btn btn-sm btn-danger" data-nav-item="true" data-col-delete="${c.id}">Excluir</button>
          </div>`
          )
          .join('')}
        <div class="new-collection">
          <input id="set-new-col" class="input" maxlength="40" placeholder="Nova coleção" data-nav-item="true" />
          <button class="btn btn-primary" data-nav-item="true" id="btn-set-new-col">Criar</button>
        </div>
      </div>
    `;

    container.querySelector('#btn-reset-home')?.addEventListener('click', () => {
      state.resetHomeLayout();
      soundFX.play('confirm');
      renderSettingsTabContent();
    });

    container.querySelectorAll('[data-shelf-move]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const id = btn.dataset.shelfMove;
        const dir = btn.dataset.dir;
        if (state.moveHomeShelf(id, Number(dir))) {
          soundFX.play('move');
          renderSettingsTabContent();
          focusModalItem(`[data-shelf-move="${CSS.escape(id)}"][data-dir="${dir}"]:not(:disabled)`, `[data-shelf-hide="${CSS.escape(id)}"]`);
        }
      })
    );

    container.querySelectorAll('[data-shelf-hide]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const id = btn.dataset.shelfHide;
        const sh = catalog.find((x) => x.id === id);
        state.setHomeShelfHidden(id, !sh?.hidden);
        soundFX.play('confirm');
        renderSettingsTabContent();
        focusModalItem(`[data-shelf-hide="${CSS.escape(id)}"]`);
      })
    );

    container.querySelectorAll('[data-col-name]').forEach((input) =>
      input.addEventListener('change', () => {
        state.renameCollection(input.dataset.colName, input.value);
        showToast('Coleção renomeada.', 'success');
      })
    );

    container.querySelectorAll('[data-col-delete]').forEach((btn) =>
      btn.addEventListener('click', () => {
        if (!armButton(btn, 'Confirmar')) return;
        state.deleteCollection(btn.dataset.colDelete);
        soundFX.play('back');
        renderSettingsTabContent();
      })
    );

    const createCol = () => {
      const col = state.createCollection(container.querySelector('#set-new-col').value);
      if (!col) {
        showToast('Dê um nome para a coleção.', 'error');
        return;
      }
      soundFX.play('confirm');
      showToast(`Coleção "${col.name}" criada. Aperte X num jogo para colocar nela.`, 'success');
      renderSettingsTabContent();
    };
    container.querySelector('#btn-set-new-col')?.addEventListener('click', createCol);
    container.querySelector('#set-new-col')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') createCol();
    });
  } else if (settingsTab === 'achievements') {
    const s = state.settings;
    container.innerHTML = `
      <div class="section-toolbar">
        <div>
          <strong>RetroAchievements</strong>
          <small class="muted">Mostra suas conquistas em cada jogo (PS1, PS2, PSP, SNES, N64, GameCube, GBA, DS, Dreamcast e Saturn). A conquista em si é ganha no emulador; aqui você acompanha.</small>
        </div>
      </div>
      <div id="ra-profile" class="ra-profile hidden"></div>
      <div class="form-grid">
        <label class="field"><span>Usuário</span><input id="set-ra-user" class="input" value="${escapeHtml(s.raUser || '')}" autocomplete="off" /></label>
        <label class="field">
          <span>Web API Key</span>
          <input id="set-ra-key" type="password" class="input" value="${escapeHtml(s.raApiKey || '')}" autocomplete="off" />
        </label>
        <small class="muted">A chave fica em retroachievements.org › Settings › Keys › Web API Key. Ela só permite ler dados, e fica guardada apenas neste aparelho.</small>
        <div class="system-actions">
          <button class="btn btn-primary" data-nav-item="true" id="btn-save-ra">Salvar e testar</button>
          ${s.raUser ? '<button class="btn btn-secondary" data-nav-item="true" id="btn-clear-ra">Desconectar</button>' : ''}
        </div>
      </div>
    `;

    const showProfile = (p) => {
      const box = container.querySelector('#ra-profile');
      if (!box) return;
      box.classList.remove('hidden');
      box.innerHTML = `${p.avatar ? `<img src="${escapeHtml(p.avatar)}" alt="" />` : ''}<div><strong>${escapeHtml(p.user)}</strong><span>${p.points.toLocaleString('pt-BR')} pontos</span></div>`;
    };

    if (raIsConfigured(s)) getRaProfile(s).then(showProfile).catch(() => {});

    container.querySelector('#btn-save-ra')?.addEventListener('click', () =>
      runTask(async () => {
        const raUser = container.querySelector('#set-ra-user').value.trim();
        const raApiKey = container.querySelector('#set-ra-key').value.trim();
        if (!raUser || !raApiKey) {
          showToast('Preencha o usuário e a chave.', 'error');
          return;
        }
        const profile = await getRaProfile({ raUser, raApiKey });
        state.updateSettings({ raUser, raApiKey });
        clearRaCache();
        soundFX.play('confirm');
        showToast(`Conectado como ${profile.user}.`, 'success');
        renderSettingsTabContent();
      }, 'RetroAchievements')
    );

    container.querySelector('#btn-clear-ra')?.addEventListener('click', () => {
      state.updateSettings({ raUser: '', raApiKey: '' });
      clearRaCache();
      soundFX.play('back');
      renderSettingsTabContent();
    });
  } else if (settingsTab === 'scraper') {
    const s = state.settings;
    container.innerHTML = `
      <div class="section-toolbar">
        <div>
          <strong>Capas</strong>
          <small class="muted">Vêm do Libretro Thumbnails, sem conta. ScreenScraper e TheGamesDB são opcionais.</small>
        </div>
        <button class="btn btn-primary" data-nav-item="true" id="btn-scrape-all">Baixar capas que faltam</button>
      </div>

      <div id="scrape-progress" class="scrape-progress hidden"></div>

      <div class="form-grid">
        <label class="toggle-row" data-nav-item="true">
          <input type="checkbox" id="set-libretro" ${s.autoFetchLibretroCovers ? 'checked' : ''} />
          <span>Buscar capas sozinho (Libretro e Wikipédia)</span>
        </label>

        <div class="form-section-title">ScreenScraper</div>
        <div class="two-col">
          <label class="field"><span>Dev ID</span><input id="set-ss-devid" class="input" value="${escapeHtml(s.screenscraperDevId)}" /></label>
          <label class="field"><span>Dev Password</span><input id="set-ss-devpass" type="password" class="input" value="${escapeHtml(s.screenscraperDevPassword)}" /></label>
          <label class="field"><span>Usuário (ssid)</span><input id="set-ss-user" class="input" value="${escapeHtml(s.screenscraperUser)}" /></label>
          <label class="field"><span>Senha (sspassword)</span><input id="set-ss-pass" type="password" class="input" value="${escapeHtml(s.screenscraperPassword)}" /></label>
        </div>

        <div class="form-section-title">TheGamesDB</div>
        <label class="field">
          <span>API Key</span>
          <input id="set-tgdb-key" class="input" value="${escapeHtml(s.tgdbApiKey)}" placeholder="Chave pública da API" />
        </label>

        <div>
          <button class="btn btn-primary" data-nav-item="true" id="btn-save-scraper">Salvar</button>
        </div>
      </div>
    `;

    container.querySelector('#btn-save-scraper')?.addEventListener('click', () => {
      state.updateSettings({
        autoFetchLibretroCovers: container.querySelector('#set-libretro').checked,
        screenscraperDevId: container.querySelector('#set-ss-devid').value.trim(),
        screenscraperDevPassword: container.querySelector('#set-ss-devpass').value.trim(),
        screenscraperUser: container.querySelector('#set-ss-user').value.trim(),
        screenscraperPassword: container.querySelector('#set-ss-pass').value.trim(),
        tgdbApiKey: container.querySelector('#set-tgdb-key').value.trim()
      });
      soundFX.play('confirm');
      showToast('Salvo.', 'success');
    });

    container.querySelector('#btn-scrape-all')?.addEventListener('click', () =>
      runTask(async () => {
        const bar = container.querySelector('#scrape-progress');
        bar.classList.remove('hidden');
        bar.textContent = 'Começando…';
        const { total, found } = await state.scrapeMissingArtwork((cur, max, title) => {
          bar.textContent = `${cur}/${max} · ${title}`;
        });
        bar.textContent = total ? `Pronto: ${found} de ${total} capas encontradas.` : 'Todos os jogos já têm capa.';
      }, 'Erro ao baixar capas')
    );
  } else if (settingsTab === 'visual') {
    const s = state.settings;
    const custom = state.getCustomWallpaper();
    const levels = getWallpaperLevels();
    const opt = (value, label, current) => `<option value="${value}" ${current === value ? 'selected' : ''}>${label}</option>`;
    container.innerHTML = `
      <div class="form-grid">
        <div class="form-section-title">Papel de parede</div>
        <div class="wallpaper-row">
          <div class="wallpaper-preview ${custom ? '' : 'empty'}" style="${custom ? `background-image: url('${custom}')` : ''}">
            ${custom ? '' : '<span>Nenhuma imagem</span>'}
          </div>
          <div class="wallpaper-actions">
            <button class="btn btn-secondary" data-nav-item="true" id="btn-pick-wallpaper">${custom ? 'Trocar imagem' : 'Escolher imagem'}</button>
            ${custom ? '<button class="btn btn-ghost" data-nav-item="true" id="btn-clear-wallpaper">Remover imagem</button>' : ''}
          </div>
        </div>

        <label class="field">
          <span>Fundo da tela inicial</span>
          <select class="input" id="set-wp-mode">
            ${opt('game', 'Arte do jogo em foco', s.wallpaperMode)}
            ${custom ? opt('custom', 'Minha imagem', s.wallpaperMode) : ''}
            ${opt('none', 'Sem imagem (cinza liso)', s.wallpaperMode)}
          </select>
        </label>

        <div class="slider-field">
          <div class="slider-head"><span>Desfoque</span><output id="out-wp-blur">${levels.blur === 0 ? 'Desligado' : `${Math.round((levels.blur / 40) * 100)}%`}</output></div>
          <input type="range" class="slider" id="set-wp-blur" min="0" max="40" step="1" data-pad-step="2" value="${levels.blur}" aria-label="Desfoque do papel de parede" />
        </div>
        <div class="slider-field">
          <div class="slider-head"><span>Escurecer</span><output id="out-wp-dim">${levels.dim}%</output></div>
          <input type="range" class="slider" id="set-wp-dim" min="0" max="100" step="1" data-pad-step="5" value="${levels.dim}" aria-label="Escurecimento do papel de parede" />
        </div>
        <p class="helper-text">No controle, use ◀ ▶ sobre a barra.</p>
      </div>
    `;

    const bindSelect = (id, key) =>
      container.querySelector(id)?.addEventListener('change', (e) => {
        state.updateSettings({ [key]: e.target.value });
        applyAppearance();
      });
    bindSelect('#set-wp-mode', 'wallpaperMode');

    const blurInput = container.querySelector('#set-wp-blur');
    const dimInput = container.querySelector('#set-wp-dim');
    const paintSliders = () => {
      const blur = Number(blurInput.value);
      const dim = Number(dimInput.value);
      container.querySelector('#out-wp-blur').textContent = blur === 0 ? 'Desligado' : `${Math.round((blur / 40) * 100)}%`;
      container.querySelector('#out-wp-dim').textContent = `${dim}%`;
      for (const input of [blurInput, dimInput]) {
        const pct = ((Number(input.value) - Number(input.min)) / (Number(input.max) - Number(input.min))) * 100;
        input.style.setProperty('--fill', `${pct}%`);
      }
      setWallpaperVars(blur, dim);
    };
    // 'input' = prévia ao vivo enquanto arrasta; 'change' = grava quando solta
    blurInput.addEventListener('input', paintSliders);
    dimInput.addEventListener('input', paintSliders);
    blurInput.addEventListener('change', () => state.updateSettings({ wallpaperBlur: Number(blurInput.value) }));
    dimInput.addEventListener('change', () => state.updateSettings({ wallpaperDim: Number(dimInput.value) }));
    paintSliders();

    container.querySelector('#btn-pick-wallpaper')?.addEventListener('click', () =>
      runTask(async () => {
        const dataUrl = await nativeBridge.pickImageFile({ maxDimension: 1920 });
        if (!dataUrl) return;
        await state.setCustomWallpaper(dataUrl);
        applyAppearance();
        soundFX.play('confirm');
        
        renderSettingsTabContent();
      }, 'Erro ao carregar imagem')
    );
    container.querySelector('#btn-clear-wallpaper')?.addEventListener('click', () =>
      runTask(async () => {
        await state.clearCustomWallpaper();
        applyAppearance();
        
        renderSettingsTabContent();
      }, 'Erro ao remover imagem')
    );
  } else if (settingsTab === 'system') {
    const s = state.settings;
    const hiddenAppsCount = ['androidgames', 'androidapps'].reduce(
      (n, pid) => n + (state.platformConfigs[pid]?.excludedIds?.length || 0),
      0
    );
    container.innerHTML = `
      <div class="form-grid">
        <label class="toggle-row" data-nav-item="true">
          <input type="checkbox" id="set-sound" ${s.soundEnabled ? 'checked' : ''} />
          <span>Sons de navegação</span>
        </label>

        <label class="toggle-row" data-nav-item="true">
          <input type="checkbox" id="set-android-apps" ${s.showAndroidApps !== false ? 'checked' : ''} />
          <span>Mostrar jogos e apps do Android</span>
        </label>

        ${
          hiddenAppsCount > 0
            ? `<div><button class="btn btn-secondary" data-nav-item="true" id="btn-restore-apps">Mostrar ${hiddenAppsCount === 1 ? '1 app oculto' : `${hiddenAppsCount} apps ocultos`}</button></div>`
            : ''
        }

        ${
          nativeBridge.isNative()
            ? `<label class="toggle-row" data-nav-item="true">
          <input type="checkbox" id="set-immersive" ${s.immersiveMode !== false ? 'checked' : ''} />
          <span>Tela cheia (esconde as barras do Android; deslize da borda para vê-las)</span>
        </label>`
            : ''
        }

        <label class="toggle-row" data-nav-item="true">
          <input type="checkbox" id="set-vpad" ${s.virtualPadEnabled ? 'checked' : ''} />
          <span>Controle na tela (para jogar sem controle físico)</span>
        </label>

        <div class="form-section-title">Dados</div>
        <div class="system-actions">
          <button class="btn btn-secondary" data-nav-item="true" id="btn-export-backup">Salvar backup</button>
          <button class="btn btn-secondary" data-nav-item="true" id="btn-import-backup">Restaurar backup</button>
          <button class="btn btn-secondary" data-nav-item="true" id="btn-reset-presets">Restaurar emuladores padrão</button>
          ${nativeBridge.isNative() ? '' : '<button class="btn btn-secondary" data-nav-item="true" id="btn-seed-demo">Carregar exemplo</button>'}
          <button class="btn btn-danger" data-nav-item="true" id="btn-clear-all">Apagar tudo</button>
        </div>
      </div>
    `;

    container.querySelector('#set-sound')?.addEventListener('change', (e) => {
      state.updateSettings({ soundEnabled: e.target.checked });
      soundFX.setEnabled(e.target.checked);
    });

    container.querySelector('#set-android-apps')?.addEventListener('change', (e) => {
      const enabled = e.target.checked;
      runTask(async () => {
        await state.setShowAndroidApps(enabled);
      }, 'Erro ao carregar apps');
    });

    container.querySelector('#btn-restore-apps')?.addEventListener('click', () =>
      runTask(async () => {
        state.restoreRemovedGames('androidgames');
        state.restoreRemovedGames('androidapps');
        await state.syncAndroidApps();
        renderSettingsTabContent();
      }, 'Erro ao restaurar apps')
    );

    container.querySelector('#set-immersive')?.addEventListener('change', (e) => {
      state.updateSettings({ immersiveMode: e.target.checked });
      applyImmersive();
    });

    container.querySelector('#set-vpad')?.addEventListener('change', (e) => {
      state.updateSettings({ virtualPadEnabled: e.target.checked });
      el.virtualPad.classList.toggle('hidden', !e.target.checked);
    });

    container.querySelector('#btn-seed-demo')?.addEventListener('click', async () => {
      await state.seedDemoLibrary();
      soundFX.play('confirm');
      showToast('Biblioteca de exemplo carregada.', 'success');
    });

    container.querySelector('#btn-reset-presets')?.addEventListener('click', (e) => {
      if (!armButton(e.currentTarget, 'Desfaz suas edições nos padrão. Confirmar?')) return;
      runTask(async () => {
        await state.resetEmulatorPresets();
        soundFX.play('confirm');
        showToast('Emuladores padrão restaurados.', 'success');
        renderSettingsTabContent();
      }, 'Erro ao restaurar emuladores');
    });

    container.querySelector('#btn-export-backup')?.addEventListener('click', () =>
      runTask(async () => {
        const data = await storageService.exportBackup();
        const fileName = `retronexus-backup-${new Date().toISOString().slice(0, 10)}.json`;
        const saved = await nativeBridge.saveTextFile(fileName, JSON.stringify(data, null, 2), 'application/json');
        if (saved) showToast('Backup salvo.', 'success');
      }, 'Erro ao exportar backup')
    );

    container.querySelector('#btn-import-backup')?.addEventListener('click', () => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.json,application/json';
      input.onchange = async () => {
        const file = input.files?.[0];
        if (!file) return;
        let parsed;
        try {
          parsed = JSON.parse(await file.text());
        } catch {
          showToast('Esse arquivo não é um backup do RetroNexus.', 'error');
          return;
        }
        runTask(async () => {
          await storageService.importBackup(parsed);
          await state.init();
          soundFX.setEnabled(state.settings.soundEnabled !== false);
          el.virtualPad.classList.toggle('hidden', !state.settings.virtualPadEnabled);
          applyAppearance();
          applyImmersive();
          showToast('Backup restaurado.', 'success');
          renderSettingsTabContent();
        }, 'Erro ao restaurar backup');
      };
      input.click();
    });

    // Não usa window.confirm: o diálogo do sistema não é navegável pelo controle
    container.querySelector('#btn-clear-all')?.addEventListener('click', (e) => {
      if (!armButton(e.currentTarget, 'Apagar biblioteca, capas e ajustes?')) return;
      runTask(async () => {
        await storageService.clearAll();
        window.location.reload();
      }, 'Erro ao apagar dados');
    });
  }

  // Re-render preserva a posição do foco do controle
  updateModalFocus(modalFocusIndex, false);
}

// Confirmação em dois toques para ações destrutivas (funciona igual no toque e no controle,
// ao contrário do window.confirm). Retorna true só no segundo toque.
function armButton(btn, armedLabel) {
  if (btn.dataset.armed === 'true') return true;
  const original = btn.textContent;
  btn.dataset.armed = 'true';
  btn.textContent = armedLabel;
  btn.classList.add('armed');
  soundFX.play('error');
  setTimeout(() => {
    if (btn.isConnected && btn.dataset.armed === 'true') {
      btn.dataset.armed = '';
      btn.textContent = original;
      btn.classList.remove('armed');
    }
  }, 4000);
  return false;
}

// Coloca o foco do controle no primeiro elemento que casar com um dos seletores
function focusModalItem(...selectors) {
  const items = getModalFocusables();
  for (const sel of selectors) {
    const idx = items.findIndex((n) => n.matches(sel));
    if (idx >= 0) {
      updateModalFocus(idx, false);
      return;
    }
  }
  updateModalFocus(0, false);
}

// ---- Modal "Adicionar Console" ----
let addPlatformFromSettings = false;

function openAddPlatformModal({ fromSettings = activeModal === 'settings' } = {}) {
  addPlatformFromSettings = fromSettings;
  activeModal = 'add-platform';
  modalFocusIndex = 0;

  const available = state.getAvailablePlatforms();
  const groups = new Map();
  for (const plat of available) {
    const key = plat.custom ? 'Personalizados' : plat.maker || 'Outros';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(plat);
  }

  const groupsHtml = [...groups.entries()]
    .map(
      ([maker, plats]) => `
        <div class="add-plat-group">
          <span class="add-plat-maker">${escapeHtml(maker)}</span>
          <div class="add-plat-grid">
            ${plats
              .map(
                (plat) => `
                  <button class="add-plat-item" data-nav-item="true" data-add-pid="${plat.id}" style="--row-accent: ${plat.color}">
                    <strong>${escapeHtml(plat.short)}</strong>
                    <small>${escapeHtml(plat.name)}</small>
                  </button>`
              )
              .join('')}
          </div>
        </div>`
    )
    .join('');

  el.modalRoot.classList.remove('hidden');
  el.modalRoot.innerHTML = `
    <div class="modal-backdrop" data-close-modal="true"></div>
    <div class="modal-dialog modal-md">
      <header class="modal-header">
        <div>
          <h2>Adicionar console</h2>
        </div>
        <button class="icon-close" data-close-modal="true" aria-label="Fechar">✕</button>
      </header>
      <div class="modal-body">
        ${available.length ? groupsHtml : '<p class="muted">Você já adicionou todos os consoles da lista.</p>'}

        <div class="add-plat-custom">
          <span class="add-plat-maker">Outro console</span>
          <div class="form-grid">
            <div class="two-col">
              <label class="field"><span>Nome</span><input class="input" id="cp-name" placeholder="PlayStation 3" maxlength="40" /></label>
              <label class="field"><span>Sigla da aba</span><input class="input" id="cp-short" placeholder="PS3" maxlength="10" /></label>
            </div>
            <label class="field"><span>Extensões dos jogos</span><input class="input" id="cp-exts" placeholder=".iso .pkg" /></label>
            <div><button class="btn btn-secondary" data-nav-item="true" id="cp-create">Criar console</button></div>
          </div>
        </div>
      </div>
    </div>
  `;

  el.modalRoot.querySelectorAll('[data-add-pid]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const pid = btn.dataset.addPid;
      state.enablePlatform(pid);
      soundFX.play('confirm');
      finishAddPlatform(pid);
    })
  );

  el.modalRoot.querySelector('#cp-create')?.addEventListener('click', () => {
    try {
      const plat = state.addCustomPlatform({
        name: document.getElementById('cp-name').value,
        short: document.getElementById('cp-short').value,
        extensions: document.getElementById('cp-exts').value
      });
      soundFX.play('confirm');
      finishAddPlatform(plat.id);
    } catch (err) {
      soundFX.play('error');
      showToast(err.message, 'error');
    }
  });

  updateModalFocus(0, false);
  renderHud();
}

function finishAddPlatform(platformId) {
  const plat = state.getPlatform(platformId);
  if (addPlatformFromSettings) {
    openSettingsModal('folders');
    showToast(`${plat?.short} adicionado. Agora escolha a pasta dele.`, 'success');
    return;
  }
  activeModal = null;
  closeModal();
  state.setActiveTab(platformId);
  
}

// ---- Configuração Automática (pasta ROMs/ raiz) ----
function handleAutoSetup() {
  return runTask(async () => {
    const res = await state.autoConfigureFromRoot();
    if (!res) return;
    if (res.matched.length === 0) {
      soundFX.play('error');
      showToast(
        `Nenhuma subpasta reconhecida em "${res.root.displayName}". Os nomes esperados são psx, ps2, psp, snes, n64, gba, nds, 3ds, switch etc.`,
        'error'
      );
      return;
    }
    soundFX.play('confirm');
    const names = res.matched.map((pid) => state.getPlatform(pid)?.short || pid).join(', ');
    showToast(`${names}: ${res.total} jogos encontrados.`, 'success');
    if (res.ignored.length) {
      showToast(`Ignoradas: ${res.ignored.join(', ')}`, 'info');
    }
    for (const e of res.errors) showToast(`${e.platformId.toUpperCase()}: ${e.message}`, 'error');
    if (activeModal === 'settings') renderSettingsTabContent();
  }, 'Erro na configuração automática');
}

// ---- Modal "Adicionar / Editar Emulador" ----
function openEmulatorFormModal(emulatorId) {
  activeModal = 'emulator-form';
  editingEmulatorId = emulatorId;
  modalFocusIndex = 0;

  const existing = emulatorId ? state.getEmulator(emulatorId) : null;
  const emu = existing || {
    id: '',
    name: '',
    packageName: '',
    activity: '',
    action: 'android.intent.action.VIEW',
    category: '',
    mimeType: '',
    romMode: 'data',
    romExtraKey: '',
    romExtraType: 'string',
    romFormat: 'uri',
    extraArgs: '',
    flags: ['CLEAR_TASK', 'CLEAR_TOP'],
    platforms: ['psp'],
    cores: {},
    extensions: [],
    notes: '',
    isCustom: true
  };

  const coresText = Object.entries(emu.cores || {})
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');

  el.modalRoot.classList.remove('hidden');
  el.modalRoot.innerHTML = `
    <div class="modal-backdrop" data-close-modal="true"></div>
    <div class="modal-dialog modal-lg">
      <header class="modal-header">
        <div>
          <span class="modal-kicker">${existing ? 'Editar emulador' : 'Novo emulador'}</span>
          <h2>${existing ? escapeHtml(emu.name) : 'Sem nome'}</h2>
        </div>
        <button class="icon-close" data-close-modal="true">✕</button>
      </header>

      <form id="emulator-form" class="modal-body form-grid">
        <div class="two-col">
          <label class="field">
            <span>Nome</span>
            <input name="name" class="input" required value="${escapeHtml(emu.name)}" placeholder="ex: PPSSPP Custom" />
          </label>
          <label class="field">
            <span>Pacote</span>
            <input name="packageName" class="input" required value="${escapeHtml(emu.packageName)}" placeholder="ex: org.ppsspp.ppsspp" />
          </label>
        </div>

        <div class="two-col">
          <label class="field">
            <span>Activity (vazio = abre o app normalmente)</span>
            <input name="activity" class="input" value="${escapeHtml(emu.activity)}" placeholder="ex: org.ppsspp.ppsspp.PpssppActivity" />
          </label>
          <label class="field">
            <span>Action</span>
            <select name="action" class="input">
              <option value="android.intent.action.VIEW" ${emu.action === 'android.intent.action.VIEW' ? 'selected' : ''}>android.intent.action.VIEW</option>
              <option value="android.intent.action.MAIN" ${emu.action === 'android.intent.action.MAIN' ? 'selected' : ''}>android.intent.action.MAIN</option>
            </select>
          </label>
        </div>

        <div class="two-col">
          <label class="field">
            <span>Category</span>
            <input name="category" class="input" value="${escapeHtml(emu.category || '')}" placeholder="ex: android.intent.category.DEFAULT" />
          </label>
          <label class="field">
            <span>Flags</span>
            <input name="flags" class="input" value="${escapeHtml((emu.flags || []).join(', '))}" placeholder="CLEAR_TASK, CLEAR_TOP, SINGLE_TOP, NO_HISTORY" />
          </label>
        </div>

        <div class="three-col">
          <label class="field">
            <span>Como enviar o jogo</span>
            <select name="romMode" class="input">
              <option value="data" ${emu.romMode === 'data' ? 'selected' : ''}>setData (padrão)</option>
              <option value="extra" ${emu.romMode === 'extra' ? 'selected' : ''}>Extra (putExtra)</option>
              <option value="none" ${emu.romMode === 'none' ? 'selected' : ''}>Só os extras abaixo</option>
            </select>
          </label>
          <label class="field">
            <span>Nome do extra</span>
            <input name="romExtraKey" class="input" value="${escapeHtml(emu.romExtraKey)}" placeholder="ex: ROM, bootPath, SelectedGame" />
          </label>
          <label class="field">
            <span>Formato e tipo</span>
            <div class="inline-pair">
              <select name="romFormat" class="input">
                <option value="uri" ${emu.romFormat === 'uri' ? 'selected' : ''}>content:// (SAF)</option>
                <option value="path" ${emu.romFormat === 'path' ? 'selected' : ''}>Caminho /storage</option>
              </select>
              <select name="romExtraType" class="input">
                <option value="string" ${emu.romExtraType === 'string' ? 'selected' : ''}>String</option>
                <option value="stringArray" ${emu.romExtraType === 'stringArray' ? 'selected' : ''}>String[]</option>
                <option value="uri" ${emu.romExtraType === 'uri' ? 'selected' : ''}>Uri</option>
              </select>
            </div>
          </label>
        </div>

        <div class="two-col">
          <label class="field">
            <span>Extensões extras</span>
            <input name="extensions" class="input" value="${escapeHtml((emu.extensions || []).join(', '))}" placeholder="ex: .iso, .cso, .chd" />
          </label>
          <label class="field">
            <span>MIME type</span>
            <input name="mimeType" class="input" value="${escapeHtml(emu.mimeType)}" placeholder="ex: application/octet-stream" />
          </label>
        </div>

        <div class="field">
          <span>Consoles</span>
          <div class="platform-checkbox-grid">
            ${state.getRomPlatforms()
              .map(
                (p) => `
                <label class="chip-check">
                  <input type="checkbox" name="platforms" value="${p.id}" ${(emu.platforms || []).includes(p.id) ? 'checked' : ''} />
                  <span>${escapeHtml(p.short)}</span>
                </label>
              `
              )
              .join('')}
          </div>
        </div>

        <div class="two-col">
          <label class="field">
            <span>Extras (um por linha, CHAVE=VALOR)</span>
            <textarea name="extraArgs" class="input" rows="3" placeholder="LIBRETRO={core_path}&#10;AppStartParameters:array=-r,{rom_basename}">${escapeHtml(emu.extraArgs)}</textarea>
          </label>
          <label class="field">
            <span>Núcleos RetroArch (console=núcleo.so)</span>
            <textarea name="cores" class="input" rows="3" placeholder="psx=swanstation_libretro_android.so&#10;snes=snes9x_libretro_android.so">${escapeHtml(coresText)}</textarea>
          </label>
        </div>

        <label class="field">
          <span>Observações</span>
          <input name="notes" class="input" value="${escapeHtml(emu.notes)}" placeholder="" />
        </label>
      </form>

      <footer class="modal-footer">
        <button type="button" class="btn btn-ghost" data-nav-item="true" data-close-modal="true">Voltar</button>
        <button type="submit" form="emulator-form" class="btn btn-primary" data-nav-item="true">Salvar</button>
      </footer>
    </div>
  `;

  document.getElementById('emulator-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const platforms = fd.getAll('platforms');
    if (platforms.length === 0) {
      showToast('Marque pelo menos um console.', 'error');
      return;
    }

    const extensions = String(fd.get('extensions') || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
      .map((s) => (s.startsWith('.') ? s : `.${s}`));

    const cores = {};
    String(fd.get('cores') || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .forEach((line) => {
        const idx = line.indexOf('=');
        if (idx > 0) cores[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
      });

    await state.saveEmulator({
      id: editingEmulatorId || undefined,
      name: String(fd.get('name') || ''),
      packageName: String(fd.get('packageName') || ''),
      activity: String(fd.get('activity') || ''),
      action: String(fd.get('action') || 'android.intent.action.VIEW'),
      category: String(fd.get('category') || ''),
      flags: String(fd.get('flags') || '')
        .split(',')
        .map((f) => f.trim().toUpperCase())
        .filter((f) => ['CLEAR_TASK', 'CLEAR_TOP', 'SINGLE_TOP', 'NO_HISTORY', 'NEW_TASK'].includes(f)),
      mimeType: String(fd.get('mimeType') || ''),
      romMode: String(fd.get('romMode') || 'data'),
      romExtraKey: String(fd.get('romExtraKey') || ''),
      romExtraType: String(fd.get('romExtraType') || 'string'),
      romFormat: String(fd.get('romFormat') || 'uri'),
      extraArgs: String(fd.get('extraArgs') || ''),
      extensions,
      platforms,
      cores,
      notes: String(fd.get('notes') || ''),
      isCustom: existing ? existing.isCustom : true
    });

    soundFX.play('confirm');
    showToast('Emulador salvo.', 'success');
    openSettingsModal('emulators');
  });

  updateModalFocus(0, false);
  renderHud();
}

// ---- Busca Rápida (Botão Y) ----
function openQuickSearch() {
  if (activeModal && activeModal !== 'search') return;
  activeModal = 'search';
  el.searchBar.classList.remove('hidden');
  el.searchInput.value = state.searchQuery;
  el.searchInput.focus();
  renderHud();
}

function closeQuickSearch(clear = false) {
  if (clear) {
    state.setSearchQuery('');
    el.searchInput.value = '';
  }
  el.searchBar.classList.add('hidden');
  if (activeModal === 'search') activeModal = null;
  renderHud();
}

// ---- Orquestrador de Ações do Gamepad / Teclado / Touch ----
function handleInputAction(action) {
  // 1. Se algum modal estiver aberto
  if (activeModal && activeModal !== 'search') {
    const items = getModalFocusables();
    const current = items[modalFocusIndex];
    const editing = el.modalRoot.contains(document.activeElement) && isEditableField(document.activeElement);

    if (action === 'back') {
      soundFX.play('back');
      // B enquanto digita só sai do campo; um segundo B fecha o modal
      if (editing) {
        document.activeElement.blur();
        return;
      }
      closeModal();
      return;
    }

    // Esquerda/Direita sobre uma barra deslizante movem o valor (como o brilho do celular)
    if (current?.type === 'range' && (action === 'left' || action === 'right')) {
      nudgeRange(current, action === 'right' ? 1 : -1);
      return;
    }

    // Esquerda/Direita sobre um <select> trocam a opção em vez de mover o foco
    if (current?.tagName === 'SELECT' && (action === 'left' || action === 'right')) {
      soundFX.play('move');
      cycleSelect(current, action === 'right' ? 1 : -1);
      return;
    }

    if (activeModal === 'settings' && (action === 'prevTab' || action === 'nextTab')) {
      const order = SETTINGS_TABS.map(([id]) => id);
      const cur = order.indexOf(settingsTab);
      const next = order[(cur + (action === 'nextTab' ? 1 : -1) + order.length) % order.length];
      soundFX.play('tab');
      openSettingsModal(next);
      return;
    }

    if (action === 'up' || action === 'left') {
      soundFX.play('move');
      updateModalFocus(modalFocusIndex - 1);
      return;
    }

    if (action === 'down' || action === 'right') {
      soundFX.play('move');
      updateModalFocus(modalFocusIndex + 1);
      return;
    }

    if (action === 'confirm') {
      if (current) {
        soundFX.play('confirm');
        activateModalItem(current);
      }
      return;
    }
    return;
  }

  // 2. Se busca rápida estiver aberta
  if (activeModal === 'search') {
    if (action === 'back') {
      soundFX.play('back');
      closeQuickSearch(true);
      return;
    }
    if (action === 'down') {
      el.searchInput.blur();
      activeModal = null;
      renderHud();
      return;
    }
  }

  // 3. Navegação principal: prateleiras do Início ou grade
  const visible = state.getVisibleGames();

  if (state.isHome()) {
    const dirs = { left: [0, -1], right: [0, 1], up: [-1, 0], down: [1, 0] };
    if (dirs[action]) {
      moveHomeFocus(...dirs[action]);
      return;
    }
    if (action === 'confirm' && !state.getFocusedGame()) {
      const shelf = state.getHomeFocus().shelf;
      if (shelf?.moreTab) {
        soundFX.play('tab');
        state.setActiveTab(shelf.moreTab);
        return;
      }
    }
  }

  switch (action) {
    case 'prevTab':
      soundFX.play('tab');
      state.cycleTab(-1);
      break;

    case 'nextTab':
      soundFX.play('tab');
      state.cycleTab(1);
      break;

    case 'left':
      if (visible.length > 0 && state.focusedIndex > 0) {
        soundFX.play('move');
        state.setFocusedIndex(state.focusedIndex - 1);
      }
      break;

    case 'right':
      if (visible.length > 0 && state.focusedIndex < visible.length - 1) {
        soundFX.play('move');
        state.setFocusedIndex(state.focusedIndex + 1);
      }
      break;

    case 'up':
      if (visible.length > 0) {
        const cols = getGridColumnCount();
        const next = Math.max(0, state.focusedIndex - cols);
        if (next !== state.focusedIndex) {
          soundFX.play('move');
          state.setFocusedIndex(next);
        }
      }
      break;

    case 'down':
      if (visible.length > 0) {
        const cols = getGridColumnCount();
        const next = Math.min(visible.length - 1, state.focusedIndex + cols);
        if (next !== state.focusedIndex) {
          soundFX.play('move');
          state.setFocusedIndex(next);
        }
      }
      break;

    case 'confirm': {
      const game = state.getFocusedGame();
      if (game) handleLaunchGame(game.id);
      else el.emptyState.querySelector('[data-empty-primary]')?.click();
      break;
    }

    case 'options': {
      const game = state.getFocusedGame();
      if (game) {
        soundFX.play('confirm');
        openContextModal(game.id);
      }
      break;
    }

    case 'search':
      soundFX.play('confirm');
      openQuickSearch();
      break;

    case 'settings':
      soundFX.play('confirm');
      openSettingsModal(settingsTab);
      break;

    case 'back':
      if (state.searchQuery) {
        soundFX.play('back');
        closeQuickSearch(true);
      }
      break;

    default:
      break;
  }
}

// ---- Inicialização e Eventos ----
const gamepad = new GamepadManager({
  onAction: (action) => handleInputAction(action),
  onConnectionChange: (pads) => {
    if (pads.length > 0) {
      el.gamepadStatus.classList.remove('hidden');
      el.gamepadStatus.classList.add('connected');
      el.gamepadStatus.innerHTML = `<span class="pad-dot"></span><span class="pad-label">Controle${pads.length > 1 ? ` (${pads.length})` : ''}</span>`;
      el.gamepadStatus.title = pads.map((p) => p.id).join('\n');
      // O id que o navegador expõe vem com IDs de fabricante entre parênteses
      const name = pads[0].id.split('(')[0].trim() || 'Controle';
      showToast(`${name.slice(0, 32)} conectado`, 'info');
    } else {
      el.gamepadStatus.classList.remove('connected');
      el.gamepadStatus.classList.add('hidden');
    }
  }
});

function bindDomEvents() {
  // Clique nas abas de console
  el.platformTabs.addEventListener('click', (e) => {
    const btn = e.target.closest('.platform-tab');
    if (!btn) return;
    soundFX.play('tab');
    if (btn.dataset.addPlatform) {
      openAddPlatformModal();
      return;
    }
    state.setActiveTab(btn.dataset.tabId);
  });

  // Clique nos cards de jogo (1º toque foca, 2º toque no mesmo card inicia)
  el.gameGrid.addEventListener('click', (e) => {
    const moreBtn = e.target.closest('[data-action="card-options"]');
    if (moreBtn) {
      e.stopPropagation();
      soundFX.play('confirm');
      openContextModal(moreBtn.dataset.gameId);
      return;
    }

    const card = e.target.closest('.game-card');
    if (!card) return;

    if (card.dataset.row !== undefined) {
      // Início: 1º toque foca, 2º toque abre (ou vai para a aba, no "Ver todos")
      const row = Number(card.dataset.row);
      const col = Number(card.dataset.col);
      const cur = state.getHomeFocus();
      if (cur.row === row && cur.col === col) {
        if (card.dataset.moreTab) state.setActiveTab(card.dataset.moreTab);
        else handleLaunchGame(card.dataset.gameId);
      } else {
        soundFX.play('move');
        state.setHomeFocus(row, col);
      }
      return;
    }

    const idx = Number(card.dataset.index);
    const gameId = card.dataset.gameId;

    if (idx === state.focusedIndex) {
      handleLaunchGame(gameId);
    } else {
      soundFX.play('move');
      state.setFocusedIndex(idx);
    }
  });

  // Botões do Hero
  el.heroPlayBtn.addEventListener('click', () => {
    const g = state.getFocusedGame();
    if (g) handleLaunchGame(g.id);
    else if (state.isHome()) handleInputAction('confirm');
  });

  // Girar o celular muda o tamanho das prateleiras: recentraliza o card focado
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => syncGridFocusVisual(false), 150);
  });

  el.heroCover.addEventListener('error', () => {
    const game = state.getFocusedGame();
    const fallback = game ? state.getPlaceholderCover(game) : '';
    if (fallback && el.heroCover.getAttribute('src') !== fallback) el.heroCover.src = fallback;
  });

  // Capa que não carrega (link quebrado, sem internet) volta para a capa gerada
  el.gameGrid.addEventListener(
    'error',
    (e) => {
      const img = e.target;
      if (!(img instanceof HTMLImageElement)) return;
      if (img.classList.contains('feature-bg')) {
        img.remove();
        return;
      }
      const game = state.games.find((g) => g.id === img.closest('[data-game-id]')?.dataset.gameId);
      if (!game) return;
      const fallback = state.getPlaceholderCover(game);
      if (img.src !== fallback) {
        img.src = fallback;
        img.closest('.game-card')?.classList.add('placeholder-card');
        state.forgetBrokenArtwork(game.id);
      }
    },
    true
  );

  el.heroOptionsBtn.addEventListener('click', () => {
    const g = state.getFocusedGame();
    if (g) {
      soundFX.play('confirm');
      openContextModal(g.id);
    }
  });

  // Busca rápida
  el.searchInput.addEventListener('input', (e) => {
    state.setSearchQuery(e.target.value);
  });

  el.searchClearBtn.addEventListener('click', () => {
    soundFX.play('back');
    closeQuickSearch(true);
  });

  // Fechamento de modais por backdrop / botão X
  el.modalRoot.addEventListener('click', (e) => {
    if (e.target.closest('[data-close-modal="true"]')) {
      soundFX.play('back');
      closeModal();
    }
  });

  // Toque direto num campo do modal sincroniza o foco do controle
  el.modalRoot.addEventListener('focusin', (e) => {
    const idx = getModalFocusables().indexOf(e.target);
    if (idx >= 0 && idx !== modalFocusIndex) updateModalFocus(idx, false);
  });

  // HUD inferior clicável (funciona como botões virtuais diretos no touch)
  el.hudBar.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-hud-action]');
    const action = btn?.dataset.hudAction;
    if (action) gamepad.triggerAction(action, 'hud');
  });

  // Controle Virtual flutuante (opcional)
  el.virtualPad.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-vpad-action]');
    if (btn) gamepad.triggerAction(btn.dataset.vpadAction, 'vpad');
  });

  // Botão Voltar nativo do Android (via @capacitor/app)
  if (nativeBridge.isNative()) {
    // O botão B do controle também gera um BACK do sistema; o gamepadManager deduplica
    CapApp.addListener('backButton', () => {
      gamepad.triggerSystemBack();
    });
    // Ao voltar de um emulador (ou da Play Store), revalida emuladores instalados
    CapApp.addListener('resume', () => {
      applyImmersive();
      state.refreshInstalledStatus().catch(() => {});
      state.syncAndroidApps({ quick: true }).catch(() => {});
    });
  }
}

async function bootstrap() {
  renderClock();
  setInterval(renderClock, 5000);

  // No celular o selo não diz nada útil; no navegador avisa que é só prévia
  el.envBadge.textContent = 'prévia';
  el.envBadge.classList.toggle('hidden', nativeBridge.isNative());

  bindDomEvents();

  state.subscribe((_, reason, detail) => {
    if (reason === 'focus') {
      syncGridFocusVisual(true);
    } else if (reason === 'cover') {
      refreshGameCover(detail);
    } else {
      renderPlatformTabs();
      renderGameGrid();
    }
  });

  await state.init();

  soundFX.setEnabled(state.settings.soundEnabled !== false);
  applyAppearance();
  applyImmersive();
  initBattery();
  el.virtualPad.classList.toggle('hidden', !state.settings.virtualPadEnabled);

  renderPlatformTabs();
  renderGameGrid();
  renderHud();
  gamepad.start();
}

bootstrap();
