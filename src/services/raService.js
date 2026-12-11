/**
 * raService.js
 * RetroAchievements: progresso de conquistas do usuário em cada jogo.
 *
 * O jogo é identificado pelo nome (a lista de jogos com conquistas de cada console
 * vem da API e fica guardada por 14 dias). O RetroAchievements identifica ROMs pelo
 * hash do arquivo, mas calcular isso pelo seletor de pastas do Android em ISOs de
 * vários GB é lento demais; pelo nome acerta a grande maioria.
 *
 * Precisa do usuário e da "Web API Key" (retroachievements.org > Settings > Keys).
 */
import { searchTitle, titleKey } from './scraperService.js';

const API = 'https://retroachievements.org/API';
const MEDIA = 'https://media.retroachievements.org';

// ID do console no RetroAchievements para cada console do app
const CONSOLE_IDS = {
  psx: 12,
  ps2: 21,
  psp: 41,
  snes: 3,
  n64: 2,
  gc: 16,
  gba: 5,
  nds: 18,
  dreamcast: 40,
  saturn: 39
};

const LIST_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const PROGRESS_TTL_MS = 5 * 60 * 1000;
const LIST_CACHE = 'retronexus-ra-lists-v1';

const memoryLists = new Map();
const pendingLists = new Map();
const matchCache = new Map(); // gameId -> raGame | null
const progressCache = new Map(); // `${user}|${raId}` -> { at, data }

export function raSupportsPlatform(platformId) {
  return platformId in CONSOLE_IDS;
}

export function raIsConfigured(settings) {
  return Boolean(settings?.raUser && settings?.raApiKey);
}

export function raBadgeUrl(badgeName, earned) {
  return `${MEDIA}/Badge/${badgeName}${earned ? '' : '_lock'}.png`;
}

export function raGameUrl(raId) {
  return `https://retroachievements.org/game/${raId}`;
}

async function raFetch(endpoint, params, settings) {
  const qs = new URLSearchParams({ ...params, y: settings.raApiKey });
  const res = await fetch(`${API}/${endpoint}?${qs}`, { headers: { Accept: 'application/json' } });
  if (res.status === 401 || res.status === 403) throw new Error('Usuário ou chave do RetroAchievements inválidos.');
  if (!res.ok) throw new Error(`RetroAchievements respondeu ${res.status}.`);
  return res.json();
}

async function loadGameList(consoleId, settings) {
  if (memoryLists.has(consoleId)) return memoryLists.get(consoleId);
  const key = `/ra/${consoleId}`;
  try {
    if (typeof caches !== 'undefined') {
      const hit = await (await caches.open(LIST_CACHE)).match(key);
      if (hit) {
        const data = await hit.json();
        if (Date.now() - data.savedAt < LIST_TTL_MS) {
          memoryLists.set(consoleId, data.games);
          return data.games;
        }
      }
    }
  } catch {
    // sem Cache API: busca de novo
  }
  if (pendingLists.has(consoleId)) return pendingLists.get(consoleId);
  const job = (async () => {
    const raw = await raFetch('API_GetGameList.php', { i: String(consoleId), f: '1' }, settings);
    // Hacks, homebrew e protótipos começam com "~Hack~", "~Homebrew~" etc.
    const games = (Array.isArray(raw) ? raw : [])
      .filter((g) => g.Title && !g.Title.startsWith('~'))
      .map((g) => ({ id: g.ID, title: g.Title, icon: g.ImageIcon, count: g.NumAchievements, key: titleKey(g.Title) }));
    memoryLists.set(consoleId, games);
    try {
      if (typeof caches !== 'undefined') {
        const body = JSON.stringify({ savedAt: Date.now(), games });
        await (await caches.open(LIST_CACHE)).put(key, new Response(body, { headers: { 'Content-Type': 'application/json' } }));
      }
    } catch {
      // fica só na memória
    }
    return games;
  })().finally(() => pendingLists.delete(consoleId));
  pendingLists.set(consoleId, job);
  return job;
}

/**
 * Acha o jogo do RetroAchievements correspondente. Retorna null se o console não
 * tem conquistas ou o nome não bate com nenhum jogo.
 */
export async function findRaGame(game, settings) {
  if (!raIsConfigured(settings) || !raSupportsPlatform(game.platformId)) return null;
  if (matchCache.has(game.id)) return matchCache.get(game.id);
  const list = await loadGameList(CONSOLE_IDS[game.platformId], settings);
  const key = titleKey(searchTitle(game.title));
  // "Pokemon - Emerald Version" e "Pokemon: Emerald" não batem; tenta também sem subtítulo após " - "
  const match =
    list.find((g) => g.key === key) ||
    list.find((g) => g.key.split(' ').length > 1 && key.startsWith(`${g.key} `) && key.length - g.key.length < 12) ||
    null;
  matchCache.set(game.id, match);
  return match;
}

/**
 * Progresso do usuário no jogo: total, desbloqueadas e a lista de conquistas.
 */
export async function getRaProgress(game, settings, { fresh = false } = {}) {
  const raGame = await findRaGame(game, settings);
  if (!raGame) return null;
  const cacheKey = `${settings.raUser}|${raGame.id}`;
  const cached = progressCache.get(cacheKey);
  if (!fresh && cached && Date.now() - cached.at < PROGRESS_TTL_MS) return cached.data;

  const raw = await raFetch('API_GetGameInfoAndUserProgress.php', { u: settings.raUser, g: String(raGame.id) }, settings);
  const achievements = Object.values(raw?.Achievements || {})
    .map((a) => ({
      id: a.ID,
      title: a.Title,
      description: a.Description,
      points: a.Points,
      badge: a.BadgeName,
      earnedAt: a.DateEarnedHardcore || a.DateEarned || '',
      hardcore: Boolean(a.DateEarnedHardcore),
      order: a.DisplayOrder ?? 0
    }))
    // Desbloqueadas primeiro (mais recentes no topo), depois as que faltam na ordem do jogo
    .sort((a, b) => (a.earnedAt && b.earnedAt ? b.earnedAt.localeCompare(a.earnedAt) : a.earnedAt ? -1 : b.earnedAt ? 1 : a.order - b.order));

  const data = {
    raId: raGame.id,
    title: raw?.Title || raGame.title,
    total: raw?.NumAchievements ?? achievements.length,
    earned: raw?.NumAwardedToUser ?? achievements.filter((a) => a.earnedAt).length,
    points: achievements.reduce((n, a) => n + (a.earnedAt ? a.points : 0), 0),
    totalPoints: achievements.reduce((n, a) => n + a.points, 0),
    achievements
  };
  progressCache.set(cacheKey, { at: Date.now(), data });
  return data;
}

// Só lê o que já está em cache (para o painel do jogo não esperar a rede a cada passo do D-Pad)
export function peekRaProgress(game, settings) {
  const raGame = matchCache.get(game.id);
  if (!raGame) return raGame === null ? null : undefined;
  const cached = progressCache.get(`${settings.raUser}|${raGame.id}`);
  return cached ? cached.data : undefined;
}

export async function getRaProfile(settings) {
  const raw = await raFetch('API_GetUserProfile.php', { u: settings.raUser }, settings);
  if (!raw?.User) throw new Error('Usuário não encontrado no RetroAchievements.');
  return {
    user: raw.User,
    points: raw.TotalPoints ?? 0,
    avatar: raw.UserPic ? `https://retroachievements.org${raw.UserPic}` : ''
  };
}

export function clearRaCache() {
  matchCache.clear();
  progressCache.clear();
}
