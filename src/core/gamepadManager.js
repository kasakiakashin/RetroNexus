/**
 * gamepadManager.js
 * Motor dedicado de input sincronizando:
 * - HTML5 Gamepad API (requestAnimationFrame, deadzone 0.4, cooldown de repetição 180ms)
 * - Teclado (Setas / WASD / Enter / Esc / X / Y / Q-E / Tab)
 * - Touch / HUD clicável / Controle virtual na tela
 */

export const GAMEPAD_CONFIG = {
  DEADZONE: 0.4,
  REPEAT_COOLDOWN_MS: 180,
  INITIAL_REPEAT_DELAY_MS: 220
};

// Mapeamento padrão W3C Standard Gamepad (Xbox, DualSense, 8BitDo, Backbone, Gamesir, etc.)
const BUTTON_MAP = {
  0: 'confirm',  // A / Cross
  1: 'back',     // B / Circle
  2: 'options',  // X / Square
  3: 'search',   // Y / Triangle
  4: 'prevTab',  // L1 / LB
  5: 'nextTab',  // R1 / RB
  8: 'settings', // Select / Back / Share
  9: 'settings', // Start / Options
  12: 'up',      // D-Pad Up
  13: 'down',    // D-Pad Down
  14: 'left',    // D-Pad Left
  15: 'right'    // D-Pad Right
};

const REPEATABLE_ACTIONS = new Set(['up', 'down', 'left', 'right', 'prevTab', 'nextTab']);

// Ação -> botões do Gamepad que a produzem (para detectar teclas "fantasmas" geradas pelo Android).
const ACTION_BUTTONS = Object.entries(BUTTON_MAP).reduce((acc, [idx, action]) => {
  (acc[action] ||= []).push(Number(idx));
  return acc;
}, {});

// No Android, o WebView também converte botões do controle em eventos de teclado
// (D-Pad -> ArrowUp/Down..., A -> DPAD_CENTER/Enter, B -> BACK). Sem deduplicação,
// cada aperto seria processado duas vezes (pelo Gamepad API e pelo teclado).
const DEDUPE_WINDOW_MS = 150;
const SYSTEM_BACK_DEDUPE_MS = 700;

export class GamepadManager {
  constructor({ onAction, onConnectionChange } = {}) {
    this.onAction = onAction || (() => {});
    this.onConnectionChange = onConnectionChange || (() => {});
    this.rafId = null;
    this.running = false;

    // Estado por ação: { heldSince, lastFired }
    this.actionState = new Map();
    this.connectedPads = [];
    // Última emissão por ação: { source, t }
    this.lastEmit = new Map();

    this._loop = this._loop.bind(this);
    this._handleKeyDown = this._handleKeyDown.bind(this);
    this._handleGamepadConnected = this._handleGamepadConnected.bind(this);
    this._handleGamepadDisconnected = this._handleGamepadDisconnected.bind(this);
  }

  start() {
    if (this.running) return;
    this.running = true;

    window.addEventListener('keydown', this._handleKeyDown);
    window.addEventListener('gamepadconnected', this._handleGamepadConnected);
    window.addEventListener('gamepaddisconnected', this._handleGamepadDisconnected);

    this._syncConnectedPads();
    this.rafId = requestAnimationFrame(this._loop);
  }

  stop() {
    this.running = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    window.removeEventListener('keydown', this._handleKeyDown);
    window.removeEventListener('gamepadconnected', this._handleGamepadConnected);
    window.removeEventListener('gamepaddisconnected', this._handleGamepadDisconnected);
  }

  /**
   * Dispara uma ação programaticamente (HUD clicável, botões virtuais ou botão Voltar do Android).
   */
  triggerAction(action, source = 'touch') {
    if (!action) return;
    this._emit(action, source);
  }

  /**
   * Botão Voltar do sistema Android. O botão B do controle gera um BACK de fallback
   * no key-up, então é ignorado se o Gamepad API já emitiu 'back' há pouco tempo.
   */
  triggerSystemBack() {
    const last = this.lastEmit.get('back');
    if (last && last.source === 'gamepad' && performance.now() - last.t < SYSTEM_BACK_DEDUPE_MS) return;
    if (this._isPadPressingAction('back')) return;
    this._emit('back', 'system');
  }

  _isPadPressingAction(action) {
    if (!navigator.getGamepads) return false;
    const buttons = ACTION_BUTTONS[action] || [];
    for (const pad of navigator.getGamepads()) {
      if (!pad || !pad.connected) continue;
      if (buttons.some((i) => pad.buttons[i]?.pressed)) return true;
      const ax = pad.axes[0] ?? 0;
      const ay = pad.axes[1] ?? 0;
      if (action === 'left' && ax < -GAMEPAD_CONFIG.DEADZONE) return true;
      if (action === 'right' && ax > GAMEPAD_CONFIG.DEADZONE) return true;
      if (action === 'up' && ay < -GAMEPAD_CONFIG.DEADZONE) return true;
      if (action === 'down' && ay > GAMEPAD_CONFIG.DEADZONE) return true;
    }
    return false;
  }

  /**
   * Ponto único de emissão com deduplicação entre fontes (gamepad x teclado/sistema).
   */
  _emit(action, source) {
    const now = performance.now();
    const last = this.lastEmit.get(action);
    // Mesmo aperto físico chegando por outra via (ex: tecla gerada pelo Android) é descartado.
    if (last && last.source !== source && now - last.t < DEDUPE_WINDOW_MS) return;
    this.lastEmit.set(action, { source, t: now });
    this.onAction(action, source);
  }

  _handleGamepadConnected() {
    this._syncConnectedPads();
  }

  _handleGamepadDisconnected() {
    this._syncConnectedPads();
  }

  _syncConnectedPads() {
    const raw = navigator.getGamepads ? Array.from(navigator.getGamepads()).filter(Boolean) : [];
    const list = raw.map((p) => ({
      index: p.index,
      id: p.id,
      mapping: p.mapping
    }));

    const changed =
      list.length !== this.connectedPads.length ||
      list.some((p, i) => p.id !== this.connectedPads[i]?.id);

    if (changed) {
      this.connectedPads = list;
      this.onConnectionChange(this.connectedPads);
    }
  }

  _loop(now) {
    if (!this.running) return;
    this._pollGamepads(now);
    this.rafId = requestAnimationFrame(this._loop);
  }

  _pollGamepads(now) {
    if (!navigator.getGamepads) return;
    const pads = navigator.getGamepads();
    const activeActions = new Set();

    let foundCount = 0;
    for (let i = 0; i < pads.length; i++) {
      const pad = pads[i];
      if (!pad || !pad.connected) continue;
      foundCount++;

      // Botões digitais (D-Pad, A/B/X/Y, L1/R1, Start/Select)
      for (const [btnIndexStr, action] of Object.entries(BUTTON_MAP)) {
        const btn = pad.buttons[Number(btnIndexStr)];
        if (btn && (btn.pressed || btn.value > 0.5)) {
          activeActions.add(action);
        }
      }

      // Analógico Esquerdo com deadzone 0.4
      const axisX = pad.axes[0] ?? 0;
      const axisY = pad.axes[1] ?? 0;
      if (axisX < -GAMEPAD_CONFIG.DEADZONE) activeActions.add('left');
      if (axisX > GAMEPAD_CONFIG.DEADZONE) activeActions.add('right');
      if (axisY < -GAMEPAD_CONFIG.DEADZONE) activeActions.add('up');
      if (axisY > GAMEPAD_CONFIG.DEADZONE) activeActions.add('down');

      // Alguns controles Android mapeiam D-Pad como axes[9] (Hat Switch) ou axes[6]/[7]
      if (pad.axes.length >= 8 && pad.mapping !== 'standard') {
        const hatX = pad.axes[6] ?? 0;
        const hatY = pad.axes[7] ?? 0;
        if (hatX < -0.5) activeActions.add('left');
        if (hatX > 0.5) activeActions.add('right');
        if (hatY < -0.5) activeActions.add('up');
        if (hatY > 0.5) activeActions.add('down');
      }
    }

    if (foundCount !== this.connectedPads.length) {
      this._syncConnectedPads();
    }

    // Dispara edge-trigger imediato ou repetição após cooldown de 180ms
    for (const action of activeActions) {
      const state = this.actionState.get(action);
      if (!state) {
        this.actionState.set(action, { heldSince: now, lastFired: now });
        this._emit(action, 'gamepad');
      } else if (REPEATABLE_ACTIONS.has(action)) {
        const heldDuration = now - state.heldSince;
        const sinceLast = now - state.lastFired;
        if (
          heldDuration >= GAMEPAD_CONFIG.INITIAL_REPEAT_DELAY_MS &&
          sinceLast >= GAMEPAD_CONFIG.REPEAT_COOLDOWN_MS
        ) {
          state.lastFired = now;
          this._emit(action, 'gamepad');
        }
      }
    }

    // Limpa ações soltas
    for (const action of this.actionState.keys()) {
      if (!activeActions.has(action)) {
        this.actionState.delete(action);
      }
    }
  }

  _handleKeyDown(event) {
    const target = event.target;
    const isTyping =
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable);

    if (isTyping) {
      if (event.key === 'Escape') {
        // Esc dentro de um campo apenas sai da edição (não fecha o modal inteiro)
        event.preventDefault();
        target.blur();
        if (target.id === 'quick-search-input') this._emit('back', 'keyboard');
      } else if (event.key === 'ArrowDown' && target.id === 'quick-search-input') {
        event.preventDefault();
        target.blur();
        this._emit('down', 'keyboard');
      }
      return;
    }

    let action = null;
    switch (event.code) {
      case 'ArrowUp':
      case 'KeyW':
        action = 'up';
        break;
      case 'ArrowDown':
      case 'KeyS':
        action = 'down';
        break;
      case 'ArrowLeft':
      case 'KeyA':
        action = 'left';
        break;
      case 'ArrowRight':
      case 'KeyD':
        action = 'right';
        break;
      case 'Enter':
      case 'Space':
        action = 'confirm';
        break;
      case 'Escape':
      case 'Backspace':
        action = 'back';
        break;
      case 'KeyX':
      case 'KeyM':
        action = 'options';
        break;
      case 'KeyY':
      case 'Slash':
      case 'KeyF':
        action = 'search';
        break;
      case 'KeyQ':
      case 'PageUp':
      case 'BracketLeft':
        action = 'prevTab';
        break;
      case 'KeyE':
      case 'PageDown':
      case 'BracketRight':
        action = 'nextTab';
        break;
      case 'Tab':
      case 'F1':
        action = 'settings';
        break;
      default:
        break;
    }

    if (action) {
      // preventDefault sempre: evita "clique" nativo em botões com foco DOM e scroll da página
      event.preventDefault();
      // Tecla gerada pelo Android a partir de um botão do controle ainda pressionado:
      // o loop do Gamepad API já trata (inclusive a repetição), então ignora aqui.
      if (this._isPadPressingAction(action)) return;
      // Auto-repeat do teclado respeita o mesmo cooldown de 180ms do controle
      if (event.repeat) {
        const last = this.lastEmit.get(action);
        if (!REPEATABLE_ACTIONS.has(action)) return;
        if (last && performance.now() - last.t < GAMEPAD_CONFIG.REPEAT_COOLDOWN_MS) return;
      }
      this._emit(action, 'keyboard');
    }
  }
}
