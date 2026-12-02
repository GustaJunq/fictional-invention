# PROGRESS — Subway Speedrun Client

Última atualização: **fase 4 concluída** — seed fixa validada em 30/60/sem limite de FPS,
treino no coin no menu F1, reset rápido, separação clara entre run válida e treino.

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
  e o jogo expõe a instância em `window.game`. Os hooks envolvem métodos por nome.
- Só existe **um tema** nesta versão (Las Vegas), compilado no bundle. **Seletor de mapa descartado**.

## Como rodar

```bash
npm install                 # instala Electron, TypeScript, esbuild, webcrack
npm start                   # build + abre o client (baixa a build oficial na 1ª execução)
npm run fetch-build         # só baixa/verifica a build em ./cache
npm run validate            # validação headless (Playwright + Electron real) — ~45 min
npm run validate -- --phase=modes   # só uma fase: 1 | ls | track | seed | modes
npm run recon               # localiza os alvos do RECON.md na build em cache
npm run typecheck
```

Flags do client (`npm start -- <flag>` ou `npx electron . <flag>`):

| flag | efeito |
|---|---|
| `--livesplit=host:porta` | servidor do LiveSplit (padrão `127.0.0.1:16834`); `--livesplit=off` desliga |
| `--fps-cap=N` | limita o FPS (tem prioridade sobre o menu); 0 = sem limite |
| `--vsync` | mantém o limite de FPS / vsync do Chromium (padrão: destravado) |
| `--window=LxA` | tamanho inicial da janela (ex.: `--window=1600x900`) |
| `--offline` | não consulta a versão online; usa a build em cache |
| `--version-id=<uuid>` | fixa uma versão específica da build |
| `--profile=<dir>` | perfil separado (save/config) — usado pelos testes |
| `--software-gl` | WebGL por software (máquinas sem GPU / CI) |
| `--verbose` | repassa todo o console da página para o terminal |

### Teclas (todas trocáveis no menu, menos F11/F12)
| tecla | ação |
|---|---|
| **F1** | abre/fecha o menu (pausa a run enquanto aberto; Esc também fecha) |
| **R** | **reset rápido**: começa uma tentativa nova na hora (de qualquer tela, inclusive no meio da run) |
| **F2** | reset do LiveSplit (+ HUD), sem reiniciar a run |
| F11 / F12 | tela cheia / DevTools |

### LiveSplit
No LiveSplit: botão direito → **Control → Start TCP Server** (porta padrão 16834).
O HUD mostra `LiveSplit: conectado/desconectado`; o client reconecta sozinho a cada 3s.
**Só a run válida aciona o LiveSplit** — em seed fixa e treino os comandos são bloqueados
(o HUD mostra "inativo (não é run válida)").

## Modos (menu F1)

| modo | o que faz | indicador | LiveSplit |
|---|---|---|---|
| **Run válida** | jogo sem alterações | selo verde pequeno "RUN VÁLIDA"; título da janela "RUN VÁLIDA" | sim |
| **Seed fixa** | rota normal, mesma pista a cada run (seed escolhida/sorteada) | selo roxo grande + borda roxa + título | não |
| **Treino no coin** | trecho escolhido do catálogo: *repetir sem parar* ou *começar nele e seguir a rota normal*; opcional "variações fixas" (usa a seed) | selo laranja grande + borda laranja + título | não |

- O client **sempre abre em Run válida** (não herda o modo de treino da sessão anterior).
- A validade é **verificada**, não presumida: em Run válida, se qualquer campo do config que altera
  a run estiver fora do padrão (trecho/rota forçados, `god`, `modCoins`, `timeScale`, `speed`,
  `forcePickup`, gravidade) ou a seed estiver ativa, o selo fica **vermelho "INVÁLIDA — motivo"**,
  a borda fica vermelha, a tentativa é marcada inválida e o LiveSplit é bloqueado.
- O modo aparece no **título da janela** (útil para captura de janela no OBS).

## O que foi feito

### Fase 1 — Wrapper ✅
- `src/core/build-cache.ts`: resolve a versão ativa pela página oficial `games.poki.com/<id>`,
  baixa `index.html`, todos os JS (estáticos + imports dinâmicos achados via desofuscação),
  todos os assets e os bundles que existem. 1307 arquivos, ~37 MB em `./cache` (gitignored),
  conferidos byte a byte com o CDN. Offline → última build em cache. Arquivo faltando → baixa sob demanda.
- `src/core/game-server.ts`: protocolo `ssc://game/`; `index.html` sanitizado (sem Poki SDK, sem
  script de captura de console, sem favicons/manifest) + client injetado.
- `src/main/main.ts`: flags de performance do Chromium, FPS destravado, janela sem menu,
  **bloqueio de toda requisição http(s)** da página, popups e permissões negadas.
- `src/inject/sdk-stub.ts`: PokiSDK local sem anúncios (`rewardedBreak` → `false`); beacons descartados.
- HUD (`src/inject/overlay.ts`): FPS, timer, moedas, status do LiveSplit, flash ao pegar moeda,
  selo de modo + borda.

### Timer → LiveSplit ✅
- Timer oficial = **LiveSplit** (`src/main/livesplit.ts`, TCP com reconexão); o HUD espelha.
- Início da run (toque em "Press to play") → `reset` + `starttimer`.
- Moeda (1ª da tentativa) → `pause` + **autokill** (morte pelo caminho do próprio jogo).
- Morte normal → `pause` (uma vez por tentativa).
- **"Save me!" bloqueado** após autokill e após qualquer morte no modo no-coin → tela de fim da run.
- F2 → `reset`. Opções no menu: no-coin, autokill, pausar na morte.

### Fase 2 — Reconhecimento ✅
- `RECON.md` (formato, estado da run, pista, RNG, moedas, mapa — com local e confiança).
- `npm run recon`: 33/33 alvos únicos por assinatura; catálogo de chunks e pool de seções.

### Fase 3 — Hooks ✅
- `src/inject/hooks.ts`: hooks genéricos reversíveis (before / after / around) e de accessor.
- `src/inject/game-events.ts`: início/controle/idle/morte/revive da run, moedas (leitura e coleta),
  cada chunk colocado com **impressão digital** (nome + entidades criadas: tipo, posição, estado),
  pulo do "Save me!".
- RNG: o jogo não tem seed; o hook de RNG está no módulo da seed (contagem de sorteios por chunk).
- Contador de moedas no overlay.

### Fase 4 — Modos ✅
- **Seed fixa** (`src/inject/seed.ts`): troca o `Math.random` por um PRNG semeado **só durante
  a geração da pista** e neutraliza tudo o que dependia do frame (ver RECON.md §4):
  distância/tempo virtuais (dificuldade, expiração de repetição, timers de power-up),
  um fluxo de sorteio por chamada de geração e construção de objetos do pool fora da seed.
- **Limite de FPS** (`src/inject/fpscap.ts`): menu ou `--fps-cap`; decisão por frame nativo.
- **Treino no coin** (`src/inject/modes.ts` + `track.ts`): trecho via config nativo `chunk`;
  "começar no trecho" coloca o trecho escolhido logo após o intro e depois volta à rota normal.
- **Menu F1** (`src/inject/menu.ts`): modo, trecho, repetir/começar, variações fixas, seed,
  limite de FPS, regras do LiveSplit, troca de teclas. Pausa a run e não deixa teclas vazarem pro jogo.
- **Reset rápido** (R): nova tentativa pelo fluxo do próprio jogo, reaplicando o modo.
- **Seletor de mapa**: descartado.

## Validação (headless, Playwright + Electron real, `npm run validate`)

Fases e o que cada uma prova:
- **1 — wrapper**: jogo carrega sem erros, SDK substituído, nada de terceiros, HUD, FPS destravado.
- **ls — hooks + LiveSplit** (servidor LiveSplit falso): `reset`/`starttimer`/`pause`/`reset`;
  moeda **real** coletada por um bot de teste → autokill.
- **track — pista forçada + mortes**: config alcançado; todos os trechos após o intro = o forçado;
  morte sem moeda no modo no-coin → `pause` + sem "Save me!"; fora do no-coin → "Save me!" aparece.
- **seed — determinismo**: 3 runs reais com a mesma seed, limitadas a **30, 60 e sem limite**
  (medido: ~28 / ~58 / ~420 fps). Têm que gerar **exatamente** os mesmos 14 chunks com as mesmas
  variações (impressão digital) — inclusive o mesmo nº de sorteios por chunk. Controle negativo:
  duas runs **sem** seed têm que divergir (prova que a impressão digital é sensível).
- **modes — menu e modos, só pela interface**: F1, clique no modo, escolha do trecho, R reinicia
  (inclusive no meio da run), repetir vs começar no trecho, selos/bordas/título, LiveSplit mudo fora
  da run válida, adulteração do config em run válida detectada.

Última execução completa: ver o fim deste arquivo ("Resultado da última validação").

Limitações:
- WebGL por software no container (~7 fps em 1280×800; ~400 fps em 480×320).
- LiveSplit real não testado aqui (sem Windows/LiveSplit), só o protocolo contra um servidor falso.
- No teste da seed o herói atravessa obstáculos e não coleta itens (só no teste), para medir
  **só a geração**. Em jogo real, trechos disparados por ação do jogador (ex.: pouso do jetpack)
  dependem dessas ações: mesma seed + mesmas ações → mesma pista.
- A dificuldade em modo seed sobe pela **distância** (tempo equivalente sem tropeços), não pelo
  relógio — necessário para não depender do FPS. Na run válida nada disso muda.
- No Playwright, `waitForURL`, `reload`, `click`/`waitForSelector` não funcionam em páginas `ssc://`;
  o validador usa polling e cliques de mouse reais nas coordenadas dos elementos.

## Checklist para testar no seu PC

Instalação e wrapper
- [ ] `npm install && npm start`: a build baixa na 1ª execução (tela "Baixando build oficial…") e o jogo abre.
- [ ] Nenhum anúncio, nenhum popup; jogo funciona sem internet depois do 1º download (`--offline`).
- [ ] FPS acima da taxa do monitor no contador (canto inferior esquerdo). Testar `--vsync` e o limite no menu.
- [ ] Input: setas/WASD/Space respondem sem atraso perceptível com FPS destravado.

LiveSplit (com Control → Start TCP Server)
- [ ] HUD mostra "LiveSplit: conectado".
- [ ] Tocar em play → LiveSplit inicia junto (`reset` + `starttimer`).
- [ ] Pegar uma moeda → LiveSplit pausa e o personagem morre na hora (também de hoverboard).
- [ ] Morrer sem moeda → LiveSplit pausa e vai direto para a tela de fim, sem "Save me!".
- [ ] F2 → LiveSplit reseta. Ver se o LiveSplit pede para salvar recordes no `reset` (depende dele).
- [ ] Desligar o no-coin no menu → "Save me!" volta a aparecer; LiveSplit ainda pausa na morte.

Modos e menu
- [ ] O client sempre abre em **RUN VÁLIDA** (selo verde pequeno no topo).
- [ ] F1 abre o menu e pausa a run; teclas digitadas no menu não mexem o personagem; F1/Esc fecha e a run continua.
- [ ] Treino no coin: escolher um trecho, "Repetir" → R → só esse trecho aparece, de novo e de novo.
- [ ] "Começar no trecho" → o trecho escolhido vem logo depois do intro e depois a rota normal.
- [ ] R no meio de uma run → nova tentativa imediata no mesmo trecho.
- [ ] Em treino/seed: selo laranja/roxo grande, borda colorida, título da janela com o modo,
      e o LiveSplit **não** inicia (HUD: "inativo (não é run válida)").
- [ ] Seed fixa: duas runs seguidas com a mesma seed, jogando igual no início → mesma pista.
      Testar com o limite de FPS em 30, 60 e sem limite.
- [ ] Variações fixas no treino: o trecho repetido vem sempre com os mesmos obstáculos/moedas.
- [ ] Voltar para Run válida → selo verde, LiveSplit volta a funcionar.
- [ ] Trocar a tecla de reset rápido no menu e confirmar que a nova tecla funciona (e que não conflita com o jogo).

## Resultado da última validação

`npm run validate` (suíte completa, Electron real headless): **58/58 checagens passaram**.

| fase | checagens | destaque |
|---|---|---|
| 1 — wrapper | 9 | sem erros de console; FPS destravado ativo |
| ls — hooks + LiveSplit | 14 | moeda real coletada → `pause` + autokill |
| track — pista forçada + mortes | 13 | mortes controladas A/B ("Save me!" pulado só no no-coin) |
| seed — determinismo | 6 | 30 / 60 / sem limite (medido 26,5 / 58,8 / 417,4 fps): 14 chunks idênticos; controle sem seed diverge |
| modes — menu e modos | 16 | só pela interface (F1, cliques, R); LiveSplit mudo fora da run válida; adulteração detectada |
