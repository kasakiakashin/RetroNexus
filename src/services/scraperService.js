/**
 * scraperService.js
 * Busca de capas, nesta ordem:
 * 1. ScreenScraper e TheGamesDB, se o usuário cadastrou as credenciais
 * 2. Libretro Thumbnails: primeiro pelo nome exato do arquivo, depois por aproximação
 *    usando o índice do repositório (nomes No-Intro/Redump nem sempre batem com o da ROM)
 * 3. Wikipédia: imagem principal do artigo do jogo, que quase sempre é a capa.
 *    Cobre jogos que não estão na Libretro (ex: muitos de PSP e PS2).
 */

function sanitizeLibretroName(name) {
  // Padrão Libretro substitui caracteres inválidos de arquivo por "_"
  return name.replace(/[&*/:`<>?\\|"]/g, '_').trim();
}

/**
 * Título "de busca": sem extensão, sem tags entre parênteses/colchetes
 * (região, idioma, tradução tipo "(PT-BR)", revisão, ID de jogo de Switch).
 */
export function searchTitle(title) {
  return String(title || '')
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/\s*[[(][^\])]*[\])]/g, '')
    .replace(/_/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Chave para comparar nomes: minúsculas, sem acento, sem pontuação e sem "the"/"and".
 * "The Legend of Zelda - A Link to the Past" e "Legend of Zelda, The: A Link to the Past"
 * viram a mesma chave.
 */
export function titleKey(title) {
  return searchTitle(title)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[&_]/g, ' ')
    .replace(/[^a-z0-9 ]/g, ' ')
    .split(/\s+/)
    .filter((w) => w && w !== 'the' && w !== 'and')
    .join(' ');
}

function probeImageUrl(url, timeoutMs = 4500) {
  return new Promise((resolve) => {
    const img = new Image();
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(ok ? url : null);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    img.onload = () => finish(true);
    img.onerror = () => finish(false);
    img.referrerPolicy = 'no-referrer';
    img.src = url;
  });
}

async function fetchJson(url, timeoutMs = 8000) {
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetch(url, { signal: ctrl?.signal, headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Nomes candidatos no padrão No-Intro/Redump usado pelo libretro-thumbnails.
 * O nome original do arquivo (com região/revisão/disco) é o mais preciso e vem primeiro.
 */
function libretroCandidates({ title, fileName }) {
  const names = [];
  if (fileName) {
    names.push(fileName.replace(/\.[^./\\]+$/, ''));
  }
  const disc = (title || '').match(/\((?:Disc|CD)\s*(\d+)\)\s*$/i);
  const discSuffix = disc ? ` (Disc ${disc[1]})` : '';
  const base = searchTitle(title);
  if (base) {
    for (const region of ['USA', 'USA, Europe', 'World', 'Europe', 'Japan, USA']) {
      names.push(`${base} (${region})${discSuffix}`);
    }
    names.push(base);
  }
  return [...new Set(names.map(sanitizeLibretroName).filter(Boolean))];
}

// ---- Índice do libretro-thumbnails (nomes de todas as capas de um console) ----
// Vem da API do GitHub (60 consultas/hora sem login), então fica guardado por 14 dias.
const INDEX_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const INDEX_CACHE = 'retronexus-libretro-index-v2';
const memoryIndex = new Map();

function libretroRepo(system) {
  return system.replace(/ /g, '_');
}

async function readCachedIndex(system) {
  if (memoryIndex.has(system)) return memoryIndex.get(system);
  try {
    if (typeof caches === 'undefined') return null;
    const cache = await caches.open(INDEX_CACHE);
    const hit = await cache.match(`/index/${encodeURIComponent(system)}`);
    if (!hit) return null;
    const data = await hit.json();
    if (Date.now() - data.savedAt > INDEX_TTL_MS) return null;
    memoryIndex.set(system, data.names);
    return data.names;
  } catch {
    return null;
  }
}

// A CDN thumbnails.libretro.com às vezes fica atrás do repositório; o arquivo bruto do GitHub sempre bate com o índice
function rawLibretroUrl(system, folder, name) {
  return `https://raw.githubusercontent.com/libretro-thumbnails/${libretroRepo(system)}/master/${folder}/${encodeURIComponent(name)}.png`;
}

async function writeCachedIndex(system, names) {
  memoryIndex.set(system, names);
  try {
    if (typeof caches === 'undefined') return;
    const cache = await caches.open(INDEX_CACHE);
    const body = JSON.stringify({ savedAt: Date.now(), names });
    await cache.put(`/index/${encodeURIComponent(system)}`, new Response(body, { headers: { 'Content-Type': 'application/json' } }));
  } catch {
    // Sem Cache API: fica só na memória até fechar o app
  }
}

const pendingIndex = new Map();

async function loadLibretroIndex(system) {
  const cached = await readCachedIndex(system);
  if (cached) return cached;
  // Vários jogos do mesmo console pedem o índice ao mesmo tempo: uma consulta só
  if (pendingIndex.has(system)) return pendingIndex.get(system);
  const job = (async () => {
    const tree = await fetchJson(
      `https://api.github.com/repos/libretro-thumbnails/${libretroRepo(system)}/git/trees/master?recursive=1`,
      20000
    );
    const paths = (tree?.tree || []).map((n) => n.path).filter((p) => p.endsWith('.png'));
    const pick = (folder) => paths.filter((p) => p.startsWith(`${folder}/`)).map((p) => p.slice(folder.length + 1, -4));
    const names = { boxarts: pick('Named_Boxarts'), snaps: pick('Named_Snaps') };
    await writeCachedIndex(system, names);
    return names;
  })().finally(() => pendingIndex.delete(system));
  pendingIndex.set(system, job);
  return job;
}

// Preferência de região quando o mesmo jogo tem várias capas
function regionScore(name) {
  if (/\(USA[,)]/.test(name)) return 0;
  if (/\(World\)/.test(name)) return 1;
  if (/\(Europe[,)]/.test(name)) return 2;
  if (/Brazil/.test(name)) return 3;
  if (/\(Japan[,)]/.test(name)) return 5;
  return 4;
}

function pickFromIndex(names, title, discNumber) {
  const key = titleKey(title);
  if (!key) return null;
  let matches = names.filter((n) => titleKey(n) === key);
  if (matches.length === 0) return null;
  if (discNumber) {
    const withDisc = matches.filter((n) => new RegExp(`\\(Disc ${discNumber}\\)`).test(n));
    if (withDisc.length) matches = withDisc;
  }
  // Evita demos/betas quando há a versão final
  const finals = matches.filter((n) => !/\((?:Demo|Beta|Proto|Sample|Kiosk)[^)]*\)/i.test(n));
  if (finals.length) matches = finals;
  return matches.sort((a, b) => regionScore(a) - regionScore(b) || a.length - b.length)[0];
}

async function fetchFromLibretro(gameInfo, platform) {
  if (!platform?.libretro) return null;

  const baseSystem = encodeURIComponent(platform.libretro);
  const urlFor = (folder, name) =>
    `https://thumbnails.libretro.com/${baseSystem}/${folder}/${encodeURIComponent(sanitizeLibretroName(name))}.png`;

  // 1) Nomes prováveis, testados em paralelo (rápido e sem depender do GitHub)
  const candidates = libretroCandidates(gameInfo);
  const results = await Promise.all(candidates.map((name) => probeImageUrl(urlFor('Named_Boxarts', name))));
  const hitIdx = results.findIndex(Boolean);
  let name = hitIdx >= 0 ? candidates[hitIdx] : null;

  // 2) Aproximação pelo índice do repositório
  if (!name) {
    try {
      const index = await loadLibretroIndex(platform.libretro);
      const disc = (gameInfo.title || '').match(/\((?:Disc|CD)\s*(\d+)\)/i)?.[1];
      const match = pickFromIndex(index.boxarts, gameInfo.title || gameInfo.fileName, disc);
      if (match) {
        const coverUrl = rawLibretroUrl(platform.libretro, 'Named_Boxarts', match);
        const snapUrl = index.snaps.includes(match) ? rawLibretroUrl(platform.libretro, 'Named_Snaps', match) : '';
        return { coverUrl, heroUrl: snapUrl || coverUrl, provider: 'Libretro' };
      }
    } catch (err) {
      console.warn('[Capas] Índice da Libretro indisponível:', err?.message || err);
    }
  }
  if (!name) return null;

  const coverUrl = urlFor('Named_Boxarts', name);
  const snap = await probeImageUrl(urlFor('Named_Snaps', name), 2500);
  return { coverUrl, heroUrl: snap || coverUrl, provider: 'Libretro' };
}

/**
 * Wikipédia: busca o artigo do jogo e usa a imagem principal (a capa, na maioria dos casos).
 * Só aceita o resultado se o título do artigo bater com o do jogo, para não trazer a foto
 * do console ou de outro jogo da série.
 */
async function fetchFromWikipedia(gameInfo, platform) {
  const title = searchTitle(gameInfo.title || gameInfo.fileName);
  const key = titleKey(title);
  if (key.length < 2) return null;

  const params = new URLSearchParams({
    action: 'query',
    format: 'json',
    origin: '*',
    generator: 'search',
    gsrlimit: '6',
    gsrsearch: `${title} ${platform?.name || ''} video game`.trim(),
    prop: 'pageimages',
    piprop: 'original',
    pilicense: 'any'
  });
  const data = await fetchJson(`https://en.wikipedia.org/w/api.php?${params}`);
  const pages = Object.values(data?.query?.pages || {}).sort((a, b) => a.index - b.index);

  const articleKey = (t) => titleKey(String(t).replace(/\((?:[^)]*video game|[^)]*game)\)/i, ''));
  const page =
    pages.find((p) => p.original?.source && articleKey(p.title) === key) ||
    // "Crisis Core" casa com "Crisis Core: Final Fantasy VII" se for o primeiro resultado
    pages.find((p) => p.index === 1 && p.original?.source && key.length >= 6 && articleKey(p.title).startsWith(key));
  if (!page) return null;

  const url = page.original.source.replace(/\?utm_[^#]*$/, '');
  // Foto do console, logotipo em SVG etc. não servem como capa
  if (/\.svg$/i.test(url) || page.original.width > page.original.height * 1.9) return null;
  return { coverUrl: url, heroUrl: url, provider: 'Wikipédia' };
}

/**
 * Consulta ScreenScraper API v2 caso credenciais estejam preenchidas.
 */
async function fetchFromScreenScraper(gameTitle, platform, settings) {
  if (!settings.screenscraperDevId || !settings.screenscraperDevPassword || !platform?.screenscraperId) {
    return null;
  }

  const params = new URLSearchParams({
    devid: settings.screenscraperDevId,
    devpassword: settings.screenscraperDevPassword,
    softname: 'RetroNexus',
    output: 'json',
    systemeid: String(platform.screenscraperId),
    recherche: gameTitle
  });

  if (settings.screenscraperUser) params.set('ssid', settings.screenscraperUser);
  if (settings.screenscraperPassword) params.set('sspassword', settings.screenscraperPassword);

  try {
    const data = await fetchJson(`https://www.screenscraper.fr/api2/jeuRecherche.php?${params.toString()}`);
    const first = data?.response?.jeux?.[0];
    if (!first?.medias) return null;

    const pickMedia = (types) => {
      for (const t of types) {
        const match = first.medias.find((m) => m.type === t && (m.region === 'us' || m.region === 'wor' || m.region === 'eu'))
          || first.medias.find((m) => m.type === t);
        if (match?.url) return match.url;
      }
      return '';
    };

    const coverUrl = pickMedia(['box-2D', 'box-3D', 'ss']);
    const heroUrl = pickMedia(['fanart', 'screenmarquee', 'ss', 'box-2D']);
    if (!coverUrl) return null;
    return { coverUrl, heroUrl: heroUrl || coverUrl, provider: 'ScreenScraper' };
  } catch (err) {
    console.warn('[Capas] ScreenScraper falhou:', err);
    return null;
  }
}

/**
 * Consulta TheGamesDB API v1 caso API Key esteja preenchida.
 */
async function fetchFromTheGamesDB(gameTitle, platform, settings) {
  if (!settings.tgdbApiKey) return null;

  const params = new URLSearchParams({
    apikey: settings.tgdbApiKey,
    name: gameTitle,
    include: 'boxart'
  });
  if (platform?.tgdbId) {
    params.set('filter[platform]', String(platform.tgdbId));
  }

  try {
    const json = await fetchJson(`https://api.thegamesdb.net/v1/Games/ByGameName?${params.toString()}`);
    const game = json?.data?.games?.[0];
    if (!game) return null;

    const baseUrl = json?.include?.boxart?.base_url?.medium || json?.include?.boxart?.base_url?.original || '';
    const images = json?.include?.boxart?.data?.[String(game.id)] || [];
    const front = images.find((i) => i.type === 'boxart' && i.side === 'front') || images[0];
    const fanart = images.find((i) => i.type === 'fanart') || images.find((i) => i.type === 'screenshot');

    if (!front?.filename || !baseUrl) return null;
    return {
      coverUrl: `${baseUrl}${front.filename}`,
      heroUrl: fanart?.filename ? `${baseUrl}${fanart.filename}` : `${baseUrl}${front.filename}`,
      provider: 'TheGamesDB'
    };
  } catch (err) {
    console.warn('[Capas] TheGamesDB falhou:', err);
    return null;
  }
}

/**
 * Procura a capa em todas as fontes. Retorna null se nenhuma tiver.
 * Lança erro só quando a Wikipédia (última fonte) não respondeu: aí o resultado
 * não é "não existe" e sim "tente de novo depois" (ex: sem internet).
 */
export async function fetchGameArtwork(game, platform, settings) {
  const gameInfo = typeof game === 'string' ? { title: game, fileName: '' } : game;
  const title = searchTitle(gameInfo.title);

  const ss = await fetchFromScreenScraper(title, platform, settings);
  if (ss) return ss;

  const tgdb = await fetchFromTheGamesDB(title, platform, settings);
  if (tgdb) return tgdb;

  const libretro = await fetchFromLibretro(gameInfo, platform);
  if (libretro) return libretro;

  return fetchFromWikipedia(gameInfo, platform);
}
