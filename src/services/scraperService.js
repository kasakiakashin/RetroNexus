/**
 * scraperService.js
 * Busca automática de Box Art e Hero Banners com suporte a:
 * 1. Libretro Thumbnails CDN (gratuito, sem chave API, ideal para consoles clássicos)
 * 2. ScreenScraper API v2 (requer credenciais devid/devpassword configuráveis)
 * 3. TheGamesDB API v1 (requer apikey configurável)
 */

function sanitizeLibretroName(name) {
  // Padrão Libretro substitui caracteres inválidos de arquivo por "_"
  return name.replace(/[&*/:`<>?\\|"]/g, '_').trim();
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

/**
 * Tenta localizar Box Art e Screenshot/Snap no CDN público da Libretro.
 */
/**
 * Nomes candidatos no padrão No-Intro/Redump usado pelo libretro-thumbnails.
 * O nome original do arquivo (com região/revisão/disco) é o mais preciso e vem primeiro.
 */
function libretroCandidates({ title, fileName }) {
  const names = [];
  if (fileName) {
    names.push(fileName.replace(/\.[^./\\]+$/, ''));
  }
  const base = (title || '').replace(/\s*\((?:Disc|CD)\s*\d+\)\s*$/i, '').trim();
  const disc = (title || '').match(/\((?:Disc|CD)\s*(\d+)\)\s*$/i);
  const discSuffix = disc ? ` (Disc ${disc[1]})` : '';
  if (base) {
    for (const region of ['USA', 'USA, Europe', 'World', 'Europe', 'Japan, USA']) {
      names.push(`${base} (${region})${discSuffix}`);
    }
    names.push(base);
  }
  return [...new Set(names.map(sanitizeLibretroName).filter(Boolean))];
}

async function fetchFromLibretro(gameInfo, platform) {
  if (!platform?.libretro) return null;

  const baseSystem = encodeURIComponent(platform.libretro);
  const candidates = libretroCandidates(gameInfo);
  const boxUrlFor = (name) => `https://thumbnails.libretro.com/${baseSystem}/Named_Boxarts/${encodeURIComponent(name)}.png`;

  // Testa todos os candidatos em paralelo e fica com o primeiro na ordem de prioridade
  const results = await Promise.all(candidates.map((name) => probeImageUrl(boxUrlFor(name))));
  const hitIdx = results.findIndex(Boolean);
  if (hitIdx < 0) return null;

  const encoded = encodeURIComponent(candidates[hitIdx]);
  const snapUrl = `https://thumbnails.libretro.com/${baseSystem}/Named_Snaps/${encoded}.png`;
  const foundSnap = await probeImageUrl(snapUrl, 2500);
  return {
    coverUrl: results[hitIdx],
    heroUrl: foundSnap || results[hitIdx],
    provider: 'Libretro Thumbnails'
  };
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
    softname: 'RetroNexusLauncher',
    output: 'json',
    systemeid: String(platform.screenscraperId),
    recherche: gameTitle
  });

  if (settings.screenscraperUser) params.set('ssid', settings.screenscraperUser);
  if (settings.screenscraperPassword) params.set('sspassword', settings.screenscraperPassword);

  try {
    const res = await fetch(`https://www.screenscraper.fr/api2/jeuRecherche.php?${params.toString()}`);
    if (!res.ok) return null;
    const data = await res.json();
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
    console.warn('[Scraper] ScreenScraper falhou:', err);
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
    const res = await fetch(`https://api.thegamesdb.net/v1/Games/ByGameName?${params.toString()}`);
    if (!res.ok) return null;
    const json = await res.json();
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
    console.warn('[Scraper] TheGamesDB falhou:', err);
    return null;
  }
}

/**
 * Orquestra a busca de capas na ordem de prioridade configurada.
 */
export async function fetchGameArtwork(game, platform, settings) {
  // Aceita string (título) ou { title, fileName }
  const gameInfo = typeof game === 'string' ? { title: game, fileName: '' } : game;
  const title = gameInfo.title || '';

  const ss = await fetchFromScreenScraper(title, platform, settings);
  if (ss) return ss;

  const tgdb = await fetchFromTheGamesDB(title, platform, settings);
  if (tgdb) return tgdb;

  if (settings.autoFetchLibretroCovers !== false) {
    const libretro = await fetchFromLibretro(gameInfo, platform);
    if (libretro) return libretro;
  }

  return null;
}
