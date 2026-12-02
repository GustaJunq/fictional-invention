# PROGRESS — Subway Speedrun Client

Última atualização: fase 2 concluída (RECON.md) + base do treino no coin via config nativo de pista + ajustes de LiveSplit/Save me.

## Descoberta importante (muda as fases 2 e 3)

A build oficial atual **não é Unity WebGL**. O Subway Surfers Web servido pelo Poki
(`game_version_id 90a06ba8-9354-4bb2-9b5e-3b9ca53cbb9b`, string interna `v1.0.18-theme-las-vegas`)
é um jogo **JavaScript** (three.js + PixiJS, empacotado com Vite/rolldown) e o bundle está
**ofuscado com javascript-obfuscator** (string array, `disableConsoleOutput`).

Consequências:
- Não existe `.wasm` nem `global-metadata.dat` → **Il2CppDumper / Il2CppInspector não se aplicam**.
- O equivalente usado: desofuscação com **webcrack** (feita automaticamente no download,
  saída em `cache/recon/<versão>/`, nunca commitada).
- "Endereços" viram **nomes em runtime**: nomes de métodos/propriedades sobrevivem à ofuscação
  (vêm da string table em runtime) e o jogo expõe a instância em `window.game`.
  Os hooks envolvem métodos por nome — mais estável que offsets de WASM.
- Só existe **um tema** nesta versão (Las Vegas), compilado no bundle; os outros mundos
  dão 404 no CDN. **Seletor de mapa descartado** (decisão do usuário).

## Como rodar

```bash
npm install                 # instala Electron, TypeScript, esbuild, webcrack
npm start                   # build + abre o client (baixa a build oficial na 1ª execução)
npm run fetch-build         # só baixa/verifica a build em ./cache
npm run validate            # validação headless (Playwright + Electron real)
npm run recon               # localiza os alvos do RECON.md na build em cache
npm run typecheck
```

Flags do client (`npm start -- <flag>` ou `npx electron . <flag>`):

| flag | efeito |
|---|---|
| `--livesplit=host:porta` | servidor do LiveSplit (padrão `127.0.0.1:16834`); `--livesplit=off` desliga |
| `--vsync` | mantém o limite de FPS / vsync (padrão: destravado) |
| `--offline` | não consulta a versão online; usa a build em cache |
| `--version-id=<uuid>` | fixa uma versão específica da build |
| `--profile=<dir>` | perfil separado (save/config) — usado pelos testes |
| `--software-gl` | WebGL por software (máquinas sem GPU / CI) |
| `--verbose` | repassa todo o console da página para o terminal |

Teclas: **F2** reset (LiveSplit + HUD), **F11** tela cheia, **F12** DevTools.

### LiveSplit
No LiveSplit: botão direito → **Control → Start TCP Server** (porta padrão 16834).
O HUD mostra `LiveSplit: conectado/desconectado`; o client reconecta sozinho a cada 3s.

## O que foi feito

### Fase 1 — Wrapper ✅
- `src/core/build-cache.ts`: resolve a versão ativa pela página oficial `games.poki.com/<id>`
  (`game_version_id`), baixa `index.html`, todos os JS (estáticos + imports dinâmicos achados
  via desofuscação), todos os assets do `asset-sizes.json` e os bundles de World Tour que existem.
  1307 arquivos, ~37 MB em `./cache` (gitignored). Arquivos conferidos byte a byte com o CDN.
  Offline → usa a última build em cache. Arquivo faltando em runtime → baixa sob demanda e registra.
- `src/core/game-server.ts`: serve a build pelo protocolo `ssc://game/`; sanitiza o `index.html`
  (remove o Poki SDK, script de captura de console, favicons/manifest) e injeta o client.
- `src/main/main.ts`: flags do Chromium (`disable-frame-rate-limit`, `disable-gpu-vsync`,
  `ignore-gpu-blocklist`, rasterização GPU, sem throttling em segundo plano…), janela limpa sem menu,
  **bloqueio de toda requisição http(s)** da página (anúncios, analytics, beacons), popups e permissões negadas.
- `src/inject/sdk-stub.ts`: PokiSDK local — sem anúncios; `rewardedBreak` devolve `false`
  (nenhuma recompensa grátis); beacons para hosts externos descartados.
- HUD (`src/inject/overlay.ts`): FPS, timer, moedas, status do LiveSplit, flash ao pegar moeda.

### Timer → LiveSplit (pedido do usuário) ✅
- O timer oficial é o **LiveSplit** (`src/main/livesplit.ts`, cliente TCP com reconexão).
  O HUD espelha os mesmos eventos.
- **Início**: quando o jogador inicia a run (toque/tecla em "Press to play" → `game.runWithIntro`)
  → `reset` + `starttimer`.
- **Moeda coletada** (primeira da tentativa) → `pause` no LiveSplit + **autokill**: o herói morre pelo
  caminho de morte do próprio jogo (`hero.player.die`), com nova tentativa se um hoverboard absorver o golpe.
- **Morte normal** → `pause` (`pauseOnDeath`, ligado por padrão; nunca manda `pause` duas vezes na mesma tentativa).
- **"Save me!" bloqueado** após autokill e após **qualquer** morte no modo no-coin (`coinEndsRun`):
  o jogo vai direto para a tela de fim da run (`nav.gameover` → `nav.toGameover`).
  Fora do modo no-coin o "Save me!" aparece normalmente.
- **F2** → `reset`.
- Opções em `settings` (localStorage `ssc:settings:v2`): `lsAutoReset`, `coinEndsRun`, `autokill`, `pauseOnDeath`.

### Fase 2 — Reconhecimento ✅
- `RECON.md`: formato da build, estado da run, geração de pista, RNG, moedas, mapa — com local e confiança.
- `npm run recon`: acha cada alvo por assinatura no código desofuscado (33/33 únicos nesta versão),
  extrai catálogo de chunks e pool de seções → `cache/recon/<versão>/recon.json`.
- Il2CppDumper/Inspector não se aplicam (não é Unity); substituídos por webcrack + assinaturas.

### Pista forçada pelo config nativo (base do treino no coin) ✅
- **Module export tap** (`src/core/game-server.ts`): única edição no JS do jogo — uma linha no fim de
  cada módulo entrega os bindings do `export{…}` ao client. O config do jogo é achado pelo formato.
- `src/inject/track.ts` (`window.__ssc.track`): `forceChunks([...])` edita `config.chunk`,
  `forceRoute(seção)` edita `config.route`, `clearForcing()`, catálogo de 50 chunks lido dos mesmos
  JSON que o jogo usa, validação de nomes (nome errado viraria chunk vazio no jogo).
- Hook `level.placeNextChunk` registra cada trecho colocado (`runInfo.chunks`).

### Hooks (base da fase 3, adiantada pelo pedido do LiveSplit) ✅
`src/inject/hooks.ts` (sistema genérico, reversível, à prova de exceção) e
`src/inject/game-events.ts`: `game.runWithIntro`, `game.run`, `game.runFromIntro`, `game.idle`,
`game.gameover`, `game.revive` e o accessor `stats.coins` (leitura e escrita).
O jogo desliga o `console` depois de carregar; o client guarda as referências antes disso.

## Validação (headless, Playwright + Electron real, `npm run validate`)

Última execução: **36/36** (fase 1: 9, LiveSplit/hooks: 14, pista forçada/mortes: 13).
- jogo carrega, `window.game` em IDLE, sem erros de console nem de página
- client injetado, SDK substituído, nenhum `<script>` de terceiros
- FPS destravado: switches ativos (FPS medido em software GL varia muito; só informativo)
- LiveSplit **falso** (servidor TCP no teste) recebe `reset`, `starttimer`, `pause`, `reset`
- moeda **real** coletada por um bot de teste → hook dispara, `pause`, herói morto, HUD pausado
- config alcançado pelo export tap; `chunk="default_epic"` → todos os trechos após o intro são `default_epic`
- morte com 0 moedas no modo no-coin → `pause` + "Save me!" pulado (tela de fim aberta);
  modo no-coin desligado → `pause` + "Save me!" aparece
- screenshots e logs em `test-results/` (gitignored)

Limitações da validação: WebGL por software (~7 fps com vsync); o LiveSplit real não foi testado aqui
(não há Windows/LiveSplit no container), só o protocolo contra um servidor falso.

## O que falta
- Fase 3: o jogo não tem seed (só `Math.random`); falta o hook de RNG de geração (contador de
  chamadas / estado do PRNG) — vem junto com a seed fixa. O resto da fase 3 já existe e está validado.
- Fase 4: seed fixa (PRNG semeado só durante a geração de pista + teste de determinismo);
  treino no coin em cima de `track` (começar num trecho, repetir trecho, reset rápido via `nav.toGame()`,
  alerta visual já existe); menu no overlay (F1).

## Checklist para testar no seu PC
(completo ao final; itens até agora)
- [ ] `npm install && npm start`: a build baixa na 1ª execução e o jogo abre sem anúncios.
- [ ] FPS acima da taxa do monitor (contador no canto inferior esquerdo); testar também `--vsync`.
- [ ] LiveSplit com TCP Server ligado: HUD mostra "conectado".
- [ ] Tocar em play → LiveSplit inicia junto.
- [ ] Pegar uma moeda → LiveSplit pausa e o personagem morre na hora.
- [ ] F2 → LiveSplit reseta.
- [ ] Morrer sem moeda → LiveSplit pausa e vai direto para a tela de fim (sem "Save me!").
- [ ] DevTools (F12): `await __ssc.track.forceChunks(['default_epic'])`, iniciar run → só esse trecho aparece.
- [ ] Ver se o LiveSplit pede para salvar recordes ao receber `reset` (depende da versão/config dele).
