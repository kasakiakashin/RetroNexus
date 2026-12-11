/**
 * romParser.js
 * Limpeza de nomes de ROMs (tags No-Intro / Redump / Switch TitleID)
 * e geração de artes de capa procedurais SVG quando não há capa baixada.
 */

const REGION_AND_TAG_PATTERNS = [
  /\s*\[[^\]]*\]/g, // [USA], [!], [SLUS-00492], [0100535012974000]
  /\s*\((?:USA|Europe|Japan|World|Brazil|En(?:,[A-Za-z-]+)*|Fr|De|Es|It|Pt|Ja|Ko|Zh|Rev\s*\w*|v\d+(?:\.\d+)*|Beta\s*\d*|Proto\s*\d*|Demo|Sample|Unl|Virtual Console|NTSC|PAL|NTSC-U|NTSC-J|PAL-E|Track\s*\d+|Disc\s*\d+|CD\s*\d+|Side\s*[AB]|1M|Alt|SGB Enhanced|GB Compatible|NP|FDS|Rumble Version)\)/gi,
  /\s*\([^)]*(?:USA|Europe|Japan|World|Rev\s*\d|v\d\.|En,|Multi\d|NTSC|PAL)[^)]*\)/gi
];

/**
 * Remove extensão e tags de região/dump do nome do arquivo de ROM.
 * Ex: "God of War (USA).iso" -> "God of War"
 */
export function cleanRomName(fileName) {
  if (!fileName || typeof fileName !== 'string') return 'Sem nome';

  // Remove extensão final (inclusive duplas como .tar.gz ou .nkit.iso)
  let name = fileName
    .replace(/\.(?:nkit\.iso|nkit\.gcz|tar\.gz)$/i, '')
    .replace(/\.[^./\\]+$/, '');

  // Extrai número de disco caso exista para reanexar de forma limpa se necessário
  const discMatch = name.match(/\((Disc|CD)\s*(\d+)\)/i);

  for (const regex of REGION_AND_TAG_PATTERNS) {
    name = name.replace(regex, '');
  }

  // Troca underscores e múltiplos espaços
  name = name
    .replace(/_/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s*[-–]\s*$/, '')
    .trim();

  if (!name) {
    name = fileName.replace(/\.[^./\\]+$/, '').trim() || 'Sem nome';
  }

  if (discMatch && !new RegExp(`Disc\\s*${discMatch[2]}`, 'i').test(name)) {
    name = `${name} (Disc ${discMatch[2]})`;
  }

  return name;
}

/**
 * Extrai a extensão em minúsculas com ponto (ex: ".iso").
 */
export function getFileExtension(fileName) {
  if (!fileName || typeof fileName !== 'string') return '';
  const idx = fileName.lastIndexOf('.');
  if (idx <= 0) return '';
  return fileName.slice(idx).toLowerCase();
}

/**
 * Extrai o basename sem extensão (útil para Vita3K TitleID).
 */
export function getFileBasename(fileName) {
  if (!fileName || typeof fileName !== 'string') return '';
  return fileName.replace(/\.[^./\\]+$/, '');
}

/**
 * Gera um ID determinístico para uma ROM a partir da plataforma e URI/caminho.
 */
export function createRomId(platformId, uriOrName) {
  const raw = `${platformId}::${uriOrName}`;
  let hash = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `rom_${platformId}_${(hash >>> 0).toString(36)}`;
}

/**
 * Escapa caracteres especiais para uso dentro de SVG.
 */
function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Quebra um título longo em até 3 linhas para caber na capa procedural.
 */
function wrapTitle(title, maxChars = 16, maxLines = 3) {
  const words = title.split(/\s+/);
  const lines = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxChars) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word.length > maxChars ? `${word.slice(0, maxChars - 1)}…` : word;
      if (lines.length >= maxLines - 1) break;
    }
  }
  if (current && lines.length < maxLines) lines.push(current);
  return lines;
}

/**
 * Capa SVG usada enquanto o jogo não tem arte baixada (ou se nenhuma fonte tiver).
 * Fundo escuro com um brilho na cor do console, em posição que varia por jogo,
 * e o título grande embaixo, como as capas "sem arte" do Steam.
 */
export function generateProceduralCover(title, platform) {
  const accent = platform?.color || '#7d8a99';
  const short = platform?.short || 'ROM';
  const lines = wrapTitle(title || 'Sem nome', 13, 4);

  // Variação estável por título: cada jogo ganha um brilho num lugar diferente
  let h = 0;
  for (const ch of String(title)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const gx = 20 + (h % 60);
  const gy = 10 + ((h >> 7) % 40);

  const lineHeight = 33;
  const firstY = 392 - (lines.length - 1) * lineHeight;
  const lineSvg = lines
    .map(
      (line, i) =>
        `<text x="24" y="${firstY + i * lineHeight}" fill="#f2f4f7" font-family="system-ui, Roboto, sans-serif" font-size="28" font-weight="700" letter-spacing="-0.3">${escapeXml(line)}</text>`
    )
    .join('');

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 420" width="300" height="420">
    <defs>
      <radialGradient id="g" cx="${gx}%" cy="${gy}%" r="85%">
        <stop offset="0" stop-color="${accent}" stop-opacity="0.55"/>
        <stop offset="0.55" stop-color="${accent}" stop-opacity="0.12"/>
        <stop offset="1" stop-color="${accent}" stop-opacity="0"/>
      </radialGradient>
      <linearGradient id="s" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0.35" stop-color="#0d1015" stop-opacity="0"/>
        <stop offset="1" stop-color="#0d1015" stop-opacity="0.85"/>
      </linearGradient>
    </defs>
    <rect width="300" height="420" fill="#181d24"/>
    <rect width="300" height="420" fill="url(#g)"/>
    <rect width="300" height="420" fill="url(#s)"/>
    <rect x="18" y="18" rx="6" width="${Math.max(44, short.length * 10 + 20)}" height="26" fill="#000" fill-opacity="0.35"/>
    <text x="28" y="36" fill="#e9edf2" fill-opacity="0.85" font-family="system-ui, Roboto, sans-serif" font-size="13" font-weight="700" letter-spacing="0.8">${escapeXml(short)}</text>
    ${lineSvg}
  </svg>`;

  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}
