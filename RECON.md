# RECON — Subway Surfers Web (fase 2, somente leitura)

Build analisada: `game_version_id 90a06ba8-9354-4bb2-9b5e-3b9ca53cbb9b`
(label interno `v1.0.18-theme-las-vegas`), baixada do CDN oficial do Poki.

> Este documento descreve a estrutura do jogo com nomes e localizações; não contém
> código do jogo. O código desofuscado fica só em `cache/recon/<versão>/` (gitignored).
> Para regenerar as localizações numa versão nova: `npm run recon`
> (gera `cache/recon/<versão>/recon.json`).

## 1. Versão do engine e formato da build

| item | resultado | confiança |
|---|---|---|
| Engine | **Não é Unity.** Jogo JavaScript: three.js (3D) + PixiJS (UI), módulos ES gerados por Vite/rolldown | Alta |
| Arquivos | `index.html` + 12 módulos JS em `assets/` (~3,5 MB), assets próprios: `.pk` (modelos/animações empacotados), `.json` (chunks, idiomas, prêmios), png/webp, ogg/mp3 | Alta |
| WASM / IL2CPP | Não existe `.wasm`, `.data`, `global-metadata.dat` nem loader do Unity | Alta |
| Ofuscação | javascript-obfuscator: string array codificada, nomes locais `_0x…`, e `disableConsoleOutput` (o `console` fica mudo depois que o jogo carrega) | Alta |
| Nomes preservados | Nomes de **métodos e propriedades** sobrevivem (resolvidos da string table em runtime). Variáveis de topo de módulo são as minificadas do Vite | Alta |
| Exports | A sintaxe `export{…}` de cada módulo fica em texto puro (não é ofuscável) | Alta |

### Il2CppDumper / Il2CppInspector
**Não se aplicam** (não há binário IL2CPP). O equivalente usado foi:
1. **webcrack** para desofuscar os 12 módulos (automático no download);
2. busca por **assinaturas** em strings decodificadas e nomes de métodos (`npm run recon`).

"Endereços", neste jogo, são **caminhos em runtime** a partir de `window.game`, que o próprio
jogo expõe. A coluna *Local* aponta arquivo:linha no código desofuscado **desta versão**.

## 2. Estado da run

| alvo | acesso em runtime | local (desofuscado) | confiança |
|---|---|---|---|
| Instância do jogo | `window.game` (o próprio jogo atribui) | index:31100 | **Alta — validado** |
| Estado | `game.state`: 0 IDLE, 1 RUNNING, 2 PAUSED, 3 GAMEOVER | index:31463 | **Alta — validado** |
| Toque em "Press to play" | `game.runWithIntro()` (async; chama `idle()` internamente antes do intro) | index:31307 | **Alta — validado** |
| Início sem intro | `game.run()` | index:31287 | Média (não usado no fluxo normal) |
| Fim do intro / controle | `game.runFromIntro()` | index:31336 | **Alta — validado** |
| Game over | `game.gameover()` | index:31377 | **Alta — validado** |
| Revive (Save me) | `game.revive()` | index:31418 | Média |
| Morte do herói | `game.hero.player.die(motivo)`; com hoverboard ativo, o 1º golpe só quebra o board; marca `player.dead` | index:20845 | **Alta — validado** |
| Sinais | `game.onReset/onIdle/onRun/onPause/onResume/onGameover/onRevive…`; chamam `ouvinte[nomeDoSinal]()` | index:31125 | **Alta — validado** |
| Fluxo de UI | `game.app.nav`: `toGame()` (inicia/reinicia run), `gameover()` (abre "Save me!" ~0,75s após a morte), `toGameover()` (tela de fim) | index:46454 / 46489 / 46475 | **Alta — validado** |
| Painéis de UI | `game.app.saveme`, `game.app.gameover`, `game.app.highScoreScreen`; aberto ⇔ `_opened === true` | — | **Alta — validado** |
| Tutorial | ligado enquanto `game.app.user.tutorial` for falso; calculado no reset da run | index:31273 | **Alta — validado** |

## 3. Geração de pista (chunks)

Modelo: a pista é uma fila de **chunks** (trechos pré-montados em JSON). Seções (`start`/`mid`/`end`)
agrupam chunks; o sistema de rota escolhe seções por dificuldade.

| alvo | acesso em runtime | local | confiança |
|---|---|---|---|
| Sistema de nível | `game.level` (`chunks`, `sequence`, `queued`, `nextPosition`) | index:29948 | **Alta — validado** |
| Colocar chunk | `game.level.placeNextChunk(nome?)` → instância com `node.__name`, `index`, `start`, `length` | index:30082 | **Alta — validado** |
| Próximo da fila | `game.level.nextInSequence()`: quando a fila acaba, pede `game.route.getSequence()` | index:30056 | Alta |
| Sequência da rota | `game.route.getSequence()` | index:30601 | **Alta — validado** |
| Pool de seções | `game.route.builder` (`sectionsMid` com pesos, `levels` easy→expert, `picked` p/ evitar repetição) | index:30427 | Alta |
| Escolha aleatória de seção | `game.route.builder.getSectionByLevel(nível)` | index:30475 | Alta |
| Biblioteca de chunks | **local ao módulo, não exportada**; nome → dados; nome desconhecido vira chunk **vazio** (só um aviso no console mudo) | index:1656 | **Alta — validado** |
| Montagem do chunk | `chunk.init()` → `mount()`; as variações internas do chunk são sorteadas aqui, de forma síncrona | index:29728 | Média |
| Dados | `assets/data/chunks-{idle,basic,full}.json` (1 + 3 + 46 chunks nomeados) | — | **Alta — validado** |

### Modo nativo de forçar trechos (base do treino no coin)
O config do jogo tem dois campos de debug lidos **ao vivo** por `getSequence()`:

| campo | efeito | padrão |
|---|---|---|
| `chunk` | lista de nomes separada por vírgula; **toda** sequência nova é exatamente essa lista (logo, repete em loop) | `''` |
| `route` | nome de seção; cada sequência = `default_fallback` + essa seção | `''` |

- O config é um singleton exportado por `ResourceBridge-*.js` (export `c` nesta versão; local `U`),
  sobrescrito por `window.GAME_CONFIG` e por parâmetros de URL **só nas chaves já existentes**.
- **Como o client o edita**: o servidor do client acrescenta, ao fim de cada módulo JS, uma linha
  que entrega os bindings do `export{…}` ao script injetado ("module export tap"). O config é
  localizado pelo **formato** (tem `chunk`, `route`, `bundlesPath`, `visibleMaxDistance`,
  `override()`), não pelo nome minificado. Nenhuma outra linha do jogo é alterada.
- **Validado** (`npm run validate -- --phase=track`): com `chunk = "default_epic"`, todos os chunks
  colocados depois do intro foram `default_epic` (1080 de comprimento, não vazios).
- Mudar o config no meio da run só vale para a **próxima** sequência; para efeito imediato o client
  esvazia `game.level.sequence`. Para começar limpo, reinicia a run (`nav.toGame()`).
- Confiança: **Alta — validado**.

### Catálogo de chunks (nome · blocos)
- idle: `intro`
- basic: `basic_b-s-b` 8 · `default_fallback` 2 · `default_tutorial` 34
- full: `default_b-s-b` 8 · `default_choice` 8 · `default_s-b-s-b` 8 · `default_s-s-s-s` 8 · `default_s-s` 8 ·
  `default_train_tops_1` 10 · `default_train_tops_2` 10 · `default_tunnel_notrain` 4 · `default_ramp_1` 2 · `default_ramp_2` 2 ·
  `default_short_1_track` 14 · `default_short_train_tops_moving` 12 · `default_short_train_tops_moving_combined` 12 ·
  `default_short_train_tops_moving_multiple` 12 · `default_short_2_tracks_start` 2 · `default_short_2_tracks_mid_var_1` 10 ·
  `default_short_2_tracks_mid_var_2` 10 · `default_short_2_tracks_end` 2 · `default_4_units_3_tracks_b-s-b` 6 ·
  `default_4_units_3_tracks_choice` 6 · `default_4_units_3_tracks_s-b-s-b` 6 · `default_4_units_3_tracks_s-s-s-s` 6 ·
  `default_4_units_3_tracks_s-s` 4 · `default_epic` 12 · `default_epic_various` 16 · `default_jetpack_landing` 4 ·
  `default_no_gameplay_1` 8 · `default_no_gameplay_2` 12 · `default_no_gameplay_epic` 12 · `default_start1` 4 ·
  `default_start2` 4 · `default_1_track_start` 4 · `default_1_track_mid_var_1` 14 · `default_1_track_mid_var_2` 14 ·
  `default_1_track_end` 2 · `default_2_tracks_start` 2 · `default_2_tracks_mid_var_1` 16 · `default_2_tracks_mid_var_2` 16 ·
  `default_2_tracks_end` 2 · `default_train_tops_moving` 20 · `default_train_tops_moving_combined` 20 ·
  `default_train_tops_moving_multiple` 20 · `default_tunnel` 6 · `default_bonus_short` 6 · `default_bonus_long` 14 ·
  `default_pogostick_start` 2

### Pool de seções da rota normal (nome · peso)
30 seções, peso 10 salvo indicação: `default_b-s-b`, `default_choice`, `default_s-b-s-b`, `default_s-s`, `default_s-s-s-s`,
`default_train_tops_1`, `default_train_tops_2`, `default_tunnel_notrain`, `default_ramp_1`, `default_epic` (40),
`default_1_track` (30), `default_2_tracks`, `default_train_tops_moving`, `default_train_tops_moving_combined`,
`default_train_tops_moving_multiple`, `default_tunnel` (30), `default_4_units_3_tracks_b-s-b`,
`default_4_units_3_tracks_choice`, `default_4_units_3_tracks_s-b-s-b`, `default_4_units_3_tracks_s-s`,
`default_4_units_3_tracks_s-s-s-s`, `default_short_1_track`, `default_ramp_2`, `default_short_2_tracks`,
`default_short_train_tops_moving(_combined|_multiple)`, `default_pogostick_start` (5), `default_bonus_short`, `default_bonus_long`.
Os níveis de dificuldade (easy → normal → hard → expert) liberam seções aos poucos; `bonus_*` e `pogostick_start` entram no nível 2.
Fora do pool: `default_start` (início da run), `default_fallback`, `tutorial`, `basic_game` (enquanto os assets completos carregam).

## 4. RNG / seed

| achado | detalhe | confiança |
|---|---|---|
| Não há RNG semeável de gameplay | nenhum PRNG próprio; **toda** a aleatoriedade usa `Math.random` (43 chamadas no módulo principal) | **Alta** |
| Seleção de rota | helper estático de sorteio de item (index:1688) usado em `getSequence` (parte `mid` da seção) e em `getSectionByLevel` | Alta |
| Variações dentro do chunk | randomizadores estáticos do montador de chunk (probabilidade de ativação, filho aleatório, filho por peso; index:6645) | Média |
| `seed` do Perlin | é só ruído visual (index:2109), não afeta a pista | Alta |
| Consumidores visuais | partículas, piscadas, efeitos também usam `Math.random` com frequência dependente de FPS | Alta |

**Seed fixa (fase 4) — implementada e validada** (`src/inject/seed.ts`). Entradas da geração
que dependiam do frame e como cada uma foi neutralizada:

| entrada | por que varia com o FPS | solução | confiança |
|---|---|---|---|
| `Math.random` | efeitos visuais consomem por frame | PRNG semeado **só** dentro de `level.nextInSequence` / `level.placeNextChunk` | **Alta — validado** |
| dificuldade `stats.level = tempo/20s` | o tempo em que a geração dispara depende do frame | tempo virtual = tempo para chegar à distância do gatilho pela curva de velocidade do jogo (110→220 u/s em 180 s) | **Alta — validado** |
| expiração de repetição (`builder.picked` × `stats.distance`) | distância lida no frame do gatilho | distância virtual = `nextPosition − visibleMaxDistance` | **Alta — validado** |
| timers de power-up (mystery box 180 s, letras 20 s) | somam `deltaSecs` | timers virtuais pelo tempo virtual | Média (não exercitado em 14 chunks) |
| **pool de objetos** (`game.pool`, `level.chunkPool`) | objeto reciclado × construído depende de quando o herói passou pelos antigos; o construtor sorteia visuais | construções usam o `Math.random` original | **Alta — validado** (era a causa da divergência) |
| desvio residual | — | um fluxo de PRNG por chamada de geração (seed, tipo, nº da chamada) | **Alta — validado** |

Resultado: 3 runs com a mesma seed a ~28 / ~58 / ~420 fps → mesmos 14 chunks, mesmas impressões
digitais e o mesmo nº de sorteios por chunk; duas runs sem seed divergem no 1º chunk.
Ressalva: trechos disparados pelo jogador (pouso do jetpack) dependem das ações do jogador.

### Detalhe da fila inicial
No início da run o jogo enfileira 3 chunks e `placeChunks()` os coloca **do fim para o começo**
(o último enfileirado é o primeiro encontrado após o intro). O treino "começar no trecho" leva isso
em conta. Confiança: **Alta — validado**.

## 5. Moedas

| alvo | acesso em runtime | local | confiança |
|---|---|---|---|
| Moedas da run | `game.stats.coins`: accessor get/set no **protótipo** do sistema de stats, sobre `stats.data.coins` | index:30670 (sistema) | **Alta — validado** |
| Coleta | o `onCollect` da moeda faz `stats.coins += 1` (passa pelo setter) | index:4684 | **Alta — validado** |
| Leitura pelo HUD | o HUD lê `stats.coins` todo frame | — | **Alta — validado** |
| Entidade moeda | em `game.level.entities`: tem `attractable` (ímã) e `arc`; posição em `body.x/y/z`; faixas em x = −20/0/+20 | — | Alta (usado pelo bot de teste) |
| Conversão no fim | na tela de fim, moedas da run viram moedas do perfil e `stats.coins` volta a 0 (fora de RUNNING) | index:41006/41031 | Alta |

## 6. Mapa / World Tour

| achado | confiança |
|---|---|
| O tema é uma **classe compilada** no bundle (Las Vegas nesta versão, index:6221), não uma escolha de runtime | Alta |
| Só existe `bundles/lasvegas/` no CDN; outros nomes de tema que aparecem no código dão 404 | Alta |
| **Seletor de mapa: descartado** (decisão do usuário) | — |

## 7. Outros pontos úteis
- Config de debug existente (não exposto no client): `god`, `modCoins`, `forcePickup`, `timeScale`, `chunkMarks`,
  `tutorial`, `debug`. Trapaças (`god`, `modCoins`…) **não** são usadas.
- Beacons para `leveldata.poki.io` (ao carregar e no 1º game over): descartados pelo client.
- O jogo escreve logs úteis (`[LevelSystem] …`, `[Chunk] Init: …`), mas o `console` está mudo; o client
  registra os próprios eventos (`[thirdrail] hook …`) usando referências guardadas antes.
