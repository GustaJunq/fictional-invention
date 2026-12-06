# PROGRESS — ThirdRail

Última atualização: **fase 6 concluída** — gravação de cada run em `.trrun` (assinado), runs de
treino/forçadas marcadas inválidas, visualizador no client (F1) e CLI para moderadores.
Fase 5: client **ThirdRail**, instalador NSIS (gerado no CI Windows), primeira execução com download +
verificação, auto-update via GitHub Releases, recon automático em versão nova do jogo.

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
npm run dist:win            # instalador NSIS (precisa de Windows, ou wine funcional)
npm run check-package       # garante que o pacote não contém arquivos do jogo
npm run trrun -- <arquivo.trrun> [--events] [--json]   # resumo de uma run para moderadores
```

Flags do client (`npm start -- <flag>` ou `npx electron . <flag>`):

| flag | efeito |
|---|---|
| `--livesplit=host:porta` | servidor do LiveSplit (padrão `127.0.0.1:16834`); `--livesplit=off` desliga |
| `--fps-cap=N` | limita o FPS (tem prioridade sobre o menu); 0 = sem limite |
| `--vsync` | mantém o limite de FPS / vsync do Chromium (padrão: destravado) |
| `--window=LxA` | tamanho inicial da janela (ex.: `--window=1600x900`) |
| `--offline` | não consulta a versão online; usa a build em cache |
| `--cache-dir=<dir>` | pasta do cache do jogo (padrão instalado: `%APPDATA%\ThirdRail\game-cache`; dev: `./cache`) |
| `--no-update` | não procura atualização do ThirdRail |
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
- `src/core/game-server.ts`: protocolo `thirdrail://game/`; `index.html` sanitizado (sem Poki SDK, sem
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

### Rename → ThirdRail ✅
Pacote (`thirdrail`, productName `ThirdRail`), janela, overlay, menu, protocolo `thirdrail://`,
API da página `__thirdrail`, logs `[thirdrail]`, IPC, variáveis `THIRDRAIL_*`, docs. O jogo só aparece
na descrição ("client para o jogo").

### Fase 5 — Distribuição (Windows) ✅ (com uma pendência de ambiente, ver abaixo)
- **Ícone próprio** (`resources/icon.svg` → `icon.png` / `icon.ico` 16–256 px): três trilhos, o terceiro
  eletrificado. Arte original, nada do jogo.
- **electron-builder** (`package.json` → `build`): NSIS x64 com escolha de pasta, atalhos, ícones do
  instalador/desinstalador; empacota só `dist/main`, `dist/inject`, `dist/ui` e o ícone.
  `npm run check-package` falha se aparecer qualquer arquivo do jogo no pacote.
- **Primeira execução** (`src/ui/firstrun.html` + `src/main/main.ts`): tela com etapas
  (versão → download → verificação → recon), barra, arquivos/MB, erro + "Tentar de novo".
  O jogo vai para `%APPDATA%\ThirdRail\game-cache` (nunca no instalador).
- **Verificação** (`src/core/integrity.ts`): `Content-Length` em cada download; manifesto com tamanho +
  SHA-256 de todos os arquivos; a cada início, checagem de tamanho de tudo + re-hash dos arquivos de
  código; faltando/alterado → **reparo automático** baixando de novo da fonte oficial. `codeHash`
  identifica a build exata do jogo (usado nos arquivos de run da fase 6).
- **Downloads pela rede do Chromium** (`net.fetch`): proxy do sistema e certificados do SO, como um
  navegador. O jogo roda numa sessão isolada (`persist:thirdrail`) com toda saída http(s) bloqueada.
- **Desofuscação dentro do app**: o webcrack precisa avaliar o decodificador de strings do ofuscador;
  o `isolated-vm` não tem build para Electron, então o app usa uma **janela Chromium oculta, com sandbox,
  sem Node e sem rede** como avaliador.
- **Recon automático**: quando a versão do jogo muda (ou não há recon), o app desofusca e roda o recon
  (`src/core/recon.ts`). O overlay mostra uma faixa: vermelha se algum ponto de integração/hook não foi
  achado (nomeando qual), azul por 10 s se está tudo OK ("integração OK (33/33)").
- **Auto-update** (`electron-updater`, provider GitHub `GustaJunq/fictional-invention`): só no app
  instalado; ao baixar, pergunta "Reiniciar agora / Depois".
- **CI de release** (`.github/workflows/release.yml`): runner Windows → typecheck → build → instalador
  NSIS → `check-package` → publica no GitHub Releases quando o push é uma tag `v*` (ex.: `v0.1.0`,
  igual à `version` do package.json).

### Fase 6 — Verificação de run ✅
- **Formato `.trrun`** (`src/core/trrun.ts`, JSON, `formatVersion 1`): versão do client; versão,
  `codeHash` e `buildHash` do jogo e se os arquivos estavam íntegros no início (vêm do processo
  principal, não da página); modo, validade + motivos, seed, trecho de treino, regras, limite de FPS;
  linha do tempo em ms desde o início (`start`, `control`, `key` down/up, `pointer` down/up com posição
  normalizada, `chunk` com nome/posição/impressão digital/`forced`, `coin`, `death`, `revive`,
  `saveMeSkipped`, `invalid`, `end`); resultado (tempo do timer, fim, moedas, distância, pontos, causa).
- **Gravação** (`src/inject/recorder.ts` → `src/main/runs.ts`): fecha a tentativa na tela de fim, num
  reset (nova tentativa), na volta ao menu ou ao fechar; arquivo em `%APPDATA%\ThirdRail\runs\`
  (`<data>_<modo>_<valida|invalida>_<tentativa>.trrun`); toast no overlay "Run salva — VÁLIDA/INVÁLIDA".
- **Inválida** quando: modo treino ou seed; qualquer chunk colocado com `chunk`/`route` forçados no
  config (verificado chunk a chunk, independente do modo escolhido); config alterado (`god`,
  `modCoins`, …); arquivos do jogo alterados; integração incompleta. Motivos no arquivo, no overlay
  (selo/borda) e na linha do tempo.
- **Integridade**: HMAC-SHA256 sobre o JSON canônico. Detecta edição manual. **Não é anti-cheat
  infalível** (a chave está no client); documentado no README.
- **Visualizador**: menu F1 → "Runs gravadas" (lista com veredito colorido; clicar abre o resumo;
  "Abrir arquivo .trrun…" abre qualquer arquivo) e CLI `npm run trrun` (códigos de saída 0/1/2).
  O resumo compara o hash do jogo da run com o do jogo instalado em quem está validando.

**Release `v0.1.0` publicada** (GitHub Releases): `ThirdRail-Setup-0.1.0.exe` (122 MB), `.blockmap` e
`latest.yml` (lido pelo auto-update), gerados pelo workflow "Release (Windows)". O instalador publicado foi
baixado e conferido: extraído com 7-Zip, o `app.asar` de dentro dele passa no `check-package` (nenhum
arquivo do jogo, código do client presente, `app-update.yml` presente).
O passo `check-package` falhou nesse workflow por um bug do próprio script (no Windows a listagem do asar
usa `\`), corrigido depois da tag: as próximas versões rodam com a checagem corrigida.

### Auto-update: por que não funcionou e correção ✅
- **Causa 1 — repositório privado:** o electron-updater busca as releases sem login; com o repo privado o
  GitHub responde 404 e a atualização falha calada. O repo agora é público.
- **Causa 2 — releases duplicadas:** o electron-builder sobe os arquivos em paralelo e, como a release
  ainda não existia, cada upload criou a sua (v0.1.1 e v0.1.2 ficaram com duas releases cada: uma com
  `.exe` + `latest.yml`, outra só com o `.blockmap`). Hoje `download/v0.1.2/latest.yml` cai na release
  certa; o `.blockmap` dá 404, então a atualização baixa o instalador inteiro (sem diferencial) — funciona.
- **Workflow corrigido:** cria a release como rascunho antes do build (todos os uploads vão para ela) e só
  publica depois do `check-package`, conferindo que existe **uma** release com `latest.yml`, `.exe` e
  `.blockmap` da versão da tag.
- **Não é mais silencioso:** F1 → "Atualização" mostra a versão e o estado (procurando / em dia /
  baixando N% / baixada / falhou: motivo) com o botão "Procurar atualização" ("Reiniciar e instalar"
  quando já baixou); avisos no overlay quando acha, baixa ou falha. Procura de novo a cada 2 h.

### LiveSplit One dentro do ThirdRail (overlay, layout compacto) ✅
- A janela é uma `BaseWindow` com o jogo ocupando **a janela inteira** e o **LiveSplit One oficial**
  (one.livesplit.org, sessão própria) **por cima, num canto** (padrão inferior direito).
- **Layout compacto só com o timer**: na 1ª execução o ThirdRail grava no LiveSplit One um layout com um
  único componente Timer da altura da caixa (`{"components":[{"Timer":{"height":110}}]}`) e recarrega a
  página. Mudou o tamanho no F1 → o layout acompanha, **desde que ainda seja o do ThirdRail**: um layout
  que você editou (F4) nunca é sobrescrito. F1 → "Layout compacto (só o timer)" reaplica por cima.
- Overlay = só o timer: página transparente, botões/barra lateral/avisos escondidos por CSS e a opção
  "Show Control Buttons" do LiveSplit One desligada automaticamente (o ThirdRail controla o timer).
- **F3** mostra/esconde o overlay (escondido → volta o timerzinho do canto). **F4** abre o LiveSplit One
  completo, grande e centralizado, para editar splits/layout; F4 de novo volta ao overlay.
- F1 → "Timer — LiveSplit One": canto (4), tamanho (P 220×80 / M 300×110 / G 400×150), opacidade,
  timer do canto (auto/sempre/nunca), "Pausar o timer quando o jogo pausar" (desligada por padrão).
- Conexão automática: servidor WebSocket local `ws://127.0.0.1:16836`; o ThirdRail dirige o diálogo do
  LiveSplit One (Settings → Server Connection → Connect → OK). Protocolo verificado no app ao vivo:
  `{"command":"start"|"pause"|"resume"|"reset"}` → eventos `Started/Paused/Resumed/Reset`. Com a tela
  Settings aberta ele recusa comandos ("Busy"), por isso a automação sempre fecha com OK.
- O LiveSplit One só cria o armazenamento (IndexedDB) depois que as configurações são salvas pela 1ª vez,
  então o layout compacto da 1ª execução é gravado logo depois da conexão automática.
- O aviso "sair com alterações não salvas?" do LiveSplit One é bloqueado só nas recargas do próprio
  ThirdRail (troca de layout) — sem isso a recarga travava.
- Os mesmos comandos vão para o LiveSplit de desktop (TCP), se conectado.
- Pausa: o botão de pausa do jogo funciona (e clicar fora do jogo também pausa, comportamento original).
  O timer continua correndo na pausa, como manda a regra de speedrun, a não ser que a opção acima esteja ligada.
- Validado: fase `lso` 17/17 (inclui gravação na 1ª execução, troca de tamanho, layout do usuário preservado).

### Streamer Mode (painel de configurações do jogo) ✅
- Linha nativa **"Streamer Mode — On/Off"** no painel da **engrenagem do jogo** (não no F1), criada com a
  mesma classe da linha "Sound" e adicionada pelo próprio `addItem` do painel; tocar alterna.
- **ON** (padrão): sem "Save me!" (vai direto para a tela de fim) e sem prancha (o duplo toque não liga o
  hoverboard). **OFF**: o jogo como é, com "Save me!" e prancha.
- Substitui a regra antiga "pular Save me no modo no-coin": quem decide agora é o Streamer Mode.
- Com OFF, reviver pelo "Save me!" depois de uma morte manda `resume` ao LiveSplit e retoma o timer do HUD
  (uma tentativa encerrada por moeda no no-coin continua pausada).
- Só tira recursos, não facilita: a run continua válida; o `.trrun` registra `streamerMode`.

### Colisão: "traseira dos trens precisa" (Modified by TR) ✅
Pedido: rotas de no-coin que exigem passar logo atrás de um trem ficam quase impossíveis porque a
hitbox de cada vagão é uma caixa fixa (18 × 29 × 58), maior que vários modelos.
- **Medido** em runtime com a `Box3` do próprio three.js do jogo, no momento em que cada vagão é montado:
  sobra da caixa atrás do modelo visível — `train_cargo` 1,43 · `train_standard` 1,09 ·
  `train_standardwagon` 0,87 · `train_freight` (locomotiva) 3,10.
- **Ajuste** (`src/inject/hitbox.ts`, menu F1 → "Colisão — Modified by TR"): corta **só** a sobra atrás do
  **último vagão** de cada trem, até o fim do modelo visível. A face que você encontra primeiro, as
  laterais, o topo e os vãos entre vagões ficam iguais. Aplicado 2 frames depois da colocação do chunk
  (o jogo adiciona objetos à cena de forma adiada); vagões reaproveitados do pool voltam a 58;
  desligar a opção restaura os vagões já na pista. A impressão digital da seed é tirada antes do ajuste.
- **Rotulagem transparente**: selo "Modified by TR" (ciano) no overlay e no título da janela; o `.trrun`
  registra a modificação e o veredito vira **MODIFIED BY TR** (CLI: código 3). Não aparece como run
  original e não é marcada inválida; o LiveSplit continua ativo. Quem modera vê exatamente o que mudou.
- O tamanho da hitbox das **moedas** não é alterado (só o dos trens, como pedido).

**Pendência de ambiente (não do projeto):** o `.exe` final do instalador não pôde ser gerado neste
container. O electron-builder executa o gerador do desinstalador NSIS via wine no Linux, e o wine dá
*segmentation fault* em qualquer executável aqui (testado com `wine cmd /c echo`). O pacote do app
(`release/win-unpacked`, com `ThirdRail.exe`) é gerado e verificado; o instalador sai no CI Windows.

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

- **dist — app empacotado** (`app.isPackaged`): pacote sem arquivos do jogo; primeira execução com
  perfil vazio baixa para `<perfil>/game-cache`, mostra o progresso, verifica (SHA-256) e abre o jogo;
  recon 33/33 dentro do app; JS alterado + asset truncado → detectados e reparados; versão nova íntegra
  → faixa azul; versão nova com ponto de integração quebrado → faixa vermelha nomeando o alvo;
  checagem de update roda sem quebrar nada.

- **streamer — Streamer Mode**: linha "Streamer Mode" no painel da engrenagem (clique de mouse real),
  alterna On/Off; ON: duplo toque não liga a prancha, morte vai direto ao fim, `.trrun` registra;
  OFF: prancha liga, "Save me!" aparece, reviver manda `resume` e o timer volta a correr.
- **hitbox — Modified by TR**: opção pelo menu → selo; só o último vagão de cada trem cortado, exatamente
  até o modelo; demais vagões com 58; `.trrun` "MODIFIED BY TR" (3); LiveSplit ativo; desligar restaura.
- **runs — arquivos de run**: run válida real com inputs → `.trrun` com identidade do client/jogo
  (hash igual ao do app), inputs datados, chunks, morte, fim; CLI "VÁLIDA / íntegra" (0); run de treino →
  inválida "modo treino" + chunks `forced` (1); trecho forçado às escondidas em modo válido → inválida;
  arquivo editado → "ADULTERADA" (2); sem assinatura → (2); visualizador no menu lista e abre o resumo.

Última execução completa: ver o fim deste arquivo ("Resultado da última validação").

Limitações:
- WebGL por software no container (~7 fps em 1280×800; ~400 fps em 480×320).
- LiveSplit real não testado aqui (sem Windows/LiveSplit), só o protocolo contra um servidor falso.
- No teste da seed o herói atravessa obstáculos e não coleta itens (só no teste), para medir
  **só a geração**. Em jogo real, trechos disparados por ação do jogador (ex.: pouso do jetpack)
  dependem dessas ações: mesma seed + mesmas ações → mesma pista.
- A dificuldade em modo seed sobe pela **distância** (tempo equivalente sem tropeços), não pelo
  relógio — necessário para não depender do FPS. Na run válida nada disso muda.
- No Playwright, `waitForURL`, `reload`, `click`/`waitForSelector` não funcionam em páginas `thirdrail://`;
  o validador usa polling e cliques de mouse reais nas coordenadas dos elementos.

## Checklist para testar no seu PC

Streamer Mode
- [ ] Engrenagem do jogo → linha "Streamer Mode": tocar alterna On/Off (e continua assim depois de reabrir o client).
- [ ] ON: duplo toque não liga a prancha; morrer vai direto para a tela de fim.
- [ ] OFF: prancha funciona; "Save me!" aparece; reviver com chave faz o LiveSplit continuar de onde pausou.

Traseira dos trens (Modified by TR)
- [ ] F1 → ligar "Traseira dos trens precisa" → selo ciano "Modified by TR".
- [ ] Testar as rotas de no-coin que passam logo atrás do último vagão: a batida deve acontecer só no modelo visível.
- [ ] Conferir que trocar de faixa entre dois vagões do mesmo trem continua igual ao jogo original.
- [ ] Ver o `.trrun` dessa run no visualizador: veredito "MODIFIED BY TR" com a modificação listada.

Gravação de runs (Fase 6)
- [ ] Fazer uma run válida até morrer → toast "Run salva — VÁLIDA" e arquivo em `%APPDATA%\ThirdRail\runs\`.
- [ ] F1 → Runs gravadas → clicar na run: veredito, tempo, moedas, chunks, versão do jogo batem com o que você jogou.
- [ ] Comparar o "Tempo (timer)" do arquivo com o tempo do LiveSplit na mesma run.
- [ ] Run em treino → arquivo e toast "INVÁLIDA" com o motivo.
- [ ] Abrir um `.trrun` num editor, mudar as moedas, salvar → no visualizador e no `npm run trrun` aparece "ADULTERADA".
- [ ] Mandar um `.trrun` para outra pessoa abrir no ThirdRail dela ("Abrir arquivo .trrun…").
- [ ] Ver o tamanho dos arquivos numa run longa (vários minutos com muitos inputs).

Instalador e atualização (Fase 5)
- [x] Tag `v0.1.0` → workflow "Release (Windows)" gerou e publicou `ThirdRail-Setup-0.1.0.exe`.
- [ ] Baixar o instalador da release e instalar no seu PC.
- [ ] Instalar: ícone do ThirdRail no instalador, atalho na área de trabalho e no menu Iniciar, pasta escolhível.
      O Windows SmartScreen deve avisar (instalador sem assinatura de código) — esperado.
- [ ] 1ª execução: tela "Baixando o jogo da fonte oficial…" com progresso → verificação → jogo abre.
      Conferir que o jogo ficou em `%APPDATA%\ThirdRail\game-cache` e que o instalador tem ~100 MB sem o jogo.
- [ ] Fechar e abrir de novo: a tela passa rápido (só verificação) e o jogo abre.
- [ ] Apagar/alterar um arquivo em `game-cache\builds\<versão>\assets` → ao abrir, é reparado sozinho.
- [x] Tag `v0.1.1` criada e publicada pelo workflow.
- [x] Tag `v0.1.2` → workflow publicou `ThirdRail-Setup-0.1.2.exe` + `latest.yml` (versão 0.1.2).
- [ ] Com a 0.1.1 instalada aberta (repo já público), o app baixa a 0.1.2 em segundo plano (~116 MB, sem
      aviso nessa versão) e pergunta "Reiniciar agora". Deixe aberto alguns minutos.
- [ ] Na próxima versão (com o workflow novo): a release sai **uma só** por tag, com `.exe`, `.blockmap` e
      `latest.yml`; F1 → "Atualização" mostra "baixando N%" e depois "Reiniciar e instalar".
- [ ] (Opcional) Apagar no GitHub as releases duplicadas que só têm o `.blockmap` (v0.1.1 e v0.1.2).
- [ ] Desinstalar: o ThirdRail sai; o cache do jogo em `%APPDATA%\ThirdRail` fica (apague à mão se quiser).

Instalação e wrapper
- [ ] `npm install && npm start`: a build baixa na 1ª execução (tela "Baixando build oficial…") e o jogo abre.
- [ ] Nenhum anúncio, nenhum popup; jogo funciona sem internet depois do 1º download (`--offline`).
- [ ] FPS acima da taxa do monitor no contador (canto inferior esquerdo). Testar `--vsync` e o limite no menu.
- [ ] Input: setas/WASD/Space respondem sem atraso perceptível com FPS destravado.

LiveSplit One (dentro do ThirdRail)
- [ ] 1ª execução: timer grande no canto inferior direito, só os números, fundo do jogo visível em volta.
- [ ] HUD mostra "LiveSplit One: conectado"; play → timer começa; morte/moeda → para; F2 → zera.
- [ ] F1 → mudar canto e tamanho (P/M/G): o timer acompanha e continua conectado.
- [ ] F4 → LiveSplit One completo no meio da tela: carregar seus splits (.lss), mudar o layout; F4 volta.
      Depois de mudar o layout, trocar o tamanho no F1 não deve apagar o seu layout.
- [ ] F3 esconde/mostra. Fechar e abrir o client: canto/tamanho/layout continuam.
- [ ] Ver se o timer fica legível na stream (OBS capturando a janela do ThirdRail).

LiveSplit (com Control → Start TCP Server)
- [ ] HUD mostra "LiveSplit: conectado".
- [ ] Tocar em play → LiveSplit inicia junto (`reset` + `starttimer`).
- [ ] Pegar uma moeda → LiveSplit pausa e o personagem morre na hora (também de hoverboard).
- [ ] Morrer sem moeda (Streamer Mode ON) → LiveSplit pausa e vai direto para a tela de fim, sem "Save me!".
- [ ] F2 → LiveSplit reseta. Ver se o LiveSplit pede para salvar recordes no `reset` (depende dele).
- [ ] Streamer Mode OFF → "Save me!" volta a aparecer; LiveSplit pausa na morte e continua se reviver.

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

`npm run validate` (suíte completa, Electron real headless + app empacotado): **125/125 checagens passaram**.

| fase | checagens | destaque |
|---|---|---|
| 1 — wrapper | 9 | sem erros de console; FPS destravado ativo |
| ls — hooks + LiveSplit | 14 | moeda real coletada → `pause` + autokill |
| track — pista forçada + mortes | 13 | mortes controladas A/B ("Save me!" pulado só no no-coin) |
| seed — determinismo | 6 | 30 / 60 / sem limite (medido 25,7 / 58,3 / 416,9 fps): 14 chunks idênticos; controle sem seed diverge |
| modes — menu e modos | 16 | só pela interface (F1, cliques, R); LiveSplit mudo fora da run válida; adulteração detectada |
| dist — app empacotado | 14 | 1ª execução com download + verificação; reparo; recon em versão nova com aviso no overlay; LiveSplit One conecta no app empacotado |
| runs — arquivos `.trrun` | 15 | válida / treino / trecho forçado / editado / sem assinatura; visualizador no menu |
| hitbox — traseira dos trens | 9 | só o último vagão é aparado; selo "Modified by TR"; desligar restaura |
| streamer — Streamer Mode | 12 | linha nativa na engrenagem; ON sem Save me/prancha; OFF com os dois |
| lso — LiveSplit One overlay | 17 | conexão automática; layout compacto na 1ª execução; tamanho P/M/G; layout do usuário preservado; F3/F4 |
