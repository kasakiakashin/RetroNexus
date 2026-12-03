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
  if (!fileName || typeof fileName !== 'string') return 'Jogo Desconhecido';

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
    name = fileName.replace(/\.[^./\\]+$/, '').trim() || 'Jogo Sem Título';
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
 * Gera uma capa SVG Data URI elegante estilo console quando não há Box Art.
 */
export function generateProceduralCover(title, platform) {
  const accent = platform?.color || '#8a8a8a';
  const short = platform?.short || 'ROM';
  const maker = platform?.maker || 'RetroNexus';
  const lines = wrapTitle(title || 'Untitled', 16, 4);

  // Capa neutra e plana: cinza com uma faixa discreta da cor do console e o título no topo
  // (a base fica livre porque o card já sobrepõe o título lá).
  const lineSvg = lines
    .map((line, i) => {
      const y = 112 + i * 30;
      return `<text x="26" y="${y}" fill="#e6e3de" font-family="system-ui, Roboto, sans-serif" font-size="24" font-weight="600">${escapeXml(line)}</text>`;
    })
    .join('');

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 420" width="300" height="420">
    <rect width="300" height="420" fill="#242424"/>
    <rect width="300" height="420" fill="${accent}" fill-opacity="0.07"/>
    <rect x="0" y="0" width="6" height="420" fill="${accent}" fill-opacity="0.55"/>
    <text x="26" y="52" fill="#a8a49d" font-family="system-ui, Roboto, sans-serif" font-size="13" font-weight="600" letter-spacing="1">${escapeXml(short)}</text>
    <text x="276" y="52" text-anchor="end" fill="#6f6b65" font-family="system-ui, Roboto, sans-serif" font-size="12" font-weight="500">${escapeXml(maker)}</text>
    <rect x="26" y="68" width="250" height="1" fill="#ffffff" fill-opacity="0.08"/>
    ${lineSvg}
  </svg>`;

  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}
