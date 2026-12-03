# RetroNexus — Frontend de Emulação Android (Capacitor + Kotlin)

Launcher estilo console (ES-DE / Daijishō / Big Picture) para Android: cadastre emuladores,
escaneie pastas de ROMs via SAF e navegue 100% pelo controle (Bluetooth/USB), teclado ou toque.

## Estrutura de pastas

```
launcher/
├── index.html                      # Shell da UI (hero, abas L1/R1, grade, HUD, modais)
├── package.json                    # Scripts npm (dev, build, android:*)
├── vite.config.js                  # Build Vite (base relativa p/ WebView)
├── capacitor.config.json           # appId com.retronexus.launcher, webDir dist
├── public/favicon.svg
├── src/
│   ├── main.js                     # UI: render, foco, modais, HUD, ações do controle
│   ├── styles/main.css             # Tema dark de console, animações a 60 FPS
│   ├── core/
│   │   ├── gamepadManager.js       # Gamepad API (rAF, deadzone 0.4, repetição 180ms) + teclado + touch
│   │   ├── stateManager.js         # Estado global: emuladores, plataformas, jogos, favoritos, recentes
│   │   └── soundEffects.js         # Sons de navegação (WebAudio)
│   ├── services/
│   │   ├── nativeBridge.js         # Ponte Capacitor → Kotlin + mock completo p/ navegador do PC
│   │   ├── storageService.js       # localStorage (config) + IndexedDB (jogos e capas)
│   │   └── scraperService.js       # Capas: libretro-thumbnails, ScreenScraper, TheGamesDB
│   ├── utils/romParser.js          # Limpeza de nomes "(USA)" "[v0]", IDs, capas procedurais
│   └── data/
│       ├── emulatorsPresets.json   # 22 presets de Intent (RetroArch, DuckStation, PPSSPP, Dolphin…)
│       └── platforms.json          # 16 plataformas: extensões, IDs ScreenScraper/TGDB/libretro
├── native/android/                 # Fonte nativa versionada (copiada p/ android/ pelo setup)
│   ├── EmulatorBridgePlugin.kt     # Plugin: PackageManager, SAF, Intents, seletor de imagem
│   ├── MainActivity.kt             # Registra o plugin no BridgeActivity
│   └── AndroidManifest.xml         # <queries> p/ Android 11+ e intent-filter HOME opcional
├── scripts/
│   ├── setup-android.mjs           # Injeta Kotlin, manifest e dependências no projeto gerado
│   └── build-apk.mjs               # Roda gradlew assembleDebug
└── android/                        # Gerado por `npx cap add android` (não versionado)
```

## Controles

| Controle | Teclado (PC) | Ação |
|---|---|---|
| D-Pad / Analógico esq. | Setas / WASD | Navegar |
| A | Enter / Espaço | Jogar / confirmar |
| B | Esc / Backspace | Voltar / fechar |
| X | X / M | Menu do jogo (favoritar, trocar emulador, capa/nome) |
| Y | Y / F / `/` | Busca rápida |
| L1 / R1 | Q / E | Trocar aba de console |
| Start / Select | Tab / F1 | Configurações e gerenciador de emuladores |

O botão Voltar do Android também funciona como B. Cada atalho do HUD no rodapé pode ser tocado.

## Parâmetros de Intent dos emuladores

Cada emulador (preset ou manual) define:

- `packageName`, `activity` (vazio = `getLaunchIntentForPackage`), `action` (`VIEW`/`MAIN`)
- `romMode`: `data` (via `Intent.setData`), `extra` (via `putExtra(romExtraKey, …)`) ou `none`
- `romFormat`: `uri` (content:// do SAF, com `FLAG_GRANT_READ_URI_PERMISSION`) ou `path` (`/storage/emulated/0/...`)
- `extraArgs`: uma linha por extra, `CHAVE=valor`; tipos com `CHAVE:int=1`, `CHAVE:bool=true`, `CHAVE:array=a,b`
- Variáveis: `{rom_uri} {rom_path} {rom_name} {rom_basename} {rom_dir} {package} {core} {core_path}`

O RetroArch usa `LIBRETRO={core_path}` com o núcleo `.so` definido por plataforma (`cores`),
e esse núcleo pode ser trocado por jogo no menu X.

## Configuração automática

Em **Start > Pastas & ROMs > 🪄 Configuração Automática** (ou no botão da tela vazia), escolha a pasta
raiz de ROMs uma única vez. Cada subpasta com nome reconhecido vira a pasta da plataforma, recebe o
primeiro emulador instalado como padrão e é escaneada na hora. Pastas com outros nomes (`BIOS`, `saves`)
são ignoradas e listadas num aviso.

Nomes aceitos (sem diferença de maiúsculas, espaços ou acentos), compatíveis com ES-DE, RetroArch e Batocera:

| Plataforma | Pastas |
|---|---|
| PS1 | `psx`, `ps1`, `psone`, `playstation` |
| PS2 / PSP / Vita | `ps2`, `psp`, `psvita` / `vita` |
| SNES / N64 | `snes`, `sfc`, `supernintendo` / `n64` |
| GameCube / Wii | `gc`, `gamecube`, `ngc` / `wii` |
| GBA / NDS / 3DS | `gba` / `nds`, `ds` / `3ds`, `n3ds` |
| Switch | `switch`, `nsw` |
| Dreamcast / Saturn | `dreamcast`, `dc` / `saturn` |
| PC (Winlator) / RPG Maker | `pc`, `windows`, `winlator` / `rpgmaker`, `joiplay` |

A tabela fica em `PLATFORM_FOLDER_ALIASES` (`src/core/stateManager.js`). Os jogos são identificados pelo
caminho do arquivo, então favoritos e histórico continuam valendo se você trocar entre a configuração
automática e a escolha de pasta por plataforma.

## Apps Android e modo tela inicial

Os apps com ícone no launcher aparecem em duas abas: **ANDROID**, com os jogos nativos (categoria "jogo"
do Android, também incluídos em "Todos"), e **APPS**, com os demais (Configurações, Play Store,
navegador...). Assim dá para usar o RetroNexus como tela inicial sem perder acesso ao resto do aparelho.

- **A** abre o app. **X** mostra Favoritar, Editar nome/capa, **Informações do App** (desinstalar,
  permissões) e **Ocultar do Launcher**.
- A lista é atualizada ao voltar para o RetroNexus. A checagem rápida, sem ícones, só recarrega tudo
  quando algum app foi instalado ou removido.
- Para desativar ou trazer de volta apps ocultos, use **Start > Sistema**.

## Guia de build

Requisitos: Node 20+, JDK 21 (o Capacitor 8 compila com Java 21) e Android SDK (API 36).

### 1. Rodar no navegador (modo simulação)

```powershell
npm install
```

```powershell
npm run dev
```

Abra http://localhost:5173. No PC, a ponte usa o mock: emuladores "instalados" simulados, pastas de
ROMs reais via File System Access API (Chrome/Edge) ou biblioteca demo, e o botão A mostra a Intent
exata que seria disparada. Controles USB/Bluetooth funcionam no navegador pela Gamepad API.

### 2. Gerar o projeto Android (uma vez)

```powershell
npm run build
```

```powershell
npm run android:add
```

`android:add` roda `npx cap add android` e depois `scripts/setup-android.mjs`, que copia o plugin
Kotlin e a MainActivity, instala o `AndroidManifest.xml` com `<queries>` e ativa Kotlin
(`jvmTarget 21`) e `androidx.documentfile` no Gradle. Se a pasta `android/` já existir, rode só
`npm run android:setup`.

### 3. Gerar o APK

Pela linha de comando (requer `JAVA_HOME` apontando para um JDK 21):

```powershell
npm run android:apk
```

APK gerado em `android/app/build/outputs/apk/debug/app-debug.apk`.

Ou pelo Android Studio:

```powershell
npm run android:sync
```

```powershell
npm run android:open
```

Depois use **Build > Build App Bundle(s) / APK(s) > Build APK(s)**.

### 4. Instalar no aparelho

```powershell
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

A cada mudança no frontend, rode `npm run android:sync` (ou `npm run android:apk`) novamente.

## Observações

- **Capas:** o libretro-thumbnails funciona sem chave. ScreenScraper e TheGamesDB pedem credenciais
  próprias, informadas na aba "Capas & APIs" das configurações.
- **Emuladores que exigem caminho real** (RetroArch, DraStic, Winlator) precisam da permissão
  "Acesso a todos os arquivos" no próprio emulador.
- **Launcher padrão:** o manifest inclui um intent-filter `HOME`, então o app pode ser escolhido como
  tela inicial em handhelds Android. Remova esse bloco se não quiser.
