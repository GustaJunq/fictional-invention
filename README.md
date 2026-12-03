# ThirdRail

Client desktop de speedrun (Electron + TypeScript) para o jogo **Subway Surfers Web**:
janela limpa (sem anúncios nem analytics), FPS destravado, integração com o **LiveSplit**,
seed fixa, treino no coin, separação clara entre run válida e treino, e gravação verificável
de cada run.

ThirdRail não é afiliado ao jogo nem aos seus donos. Os arquivos do jogo **não fazem parte
deste repositório nem do instalador**: o client baixa a build oficial (CDN do Poki) para a pasta
de dados do usuário na primeira execução, verifica cada arquivo e repara o que estiver faltando
ou alterado.

## Uso

```bash
npm install
npm start            # abre o client (baixa o jogo na 1ª vez)
npm run validate     # testes headless (Playwright + Electron)
npm run dist:win     # instalador Windows (NSIS) — ou pelo workflow "Release (Windows)"
```

No client: **F1** menu (modos, treino, runs gravadas), **R** reset rápido, **F2** reset do LiveSplit.

## Arquivos de run (`.trrun`)

Cada tentativa é gravada em `%APPDATA%\ThirdRail\runs\` como um arquivo `.trrun` (JSON) com:
versão do client, versão e hash do código do jogo, modo (válido / seed / treino), seed, regras,
linha do tempo com timestamps (inputs, chunks colocados, moedas, morte) e resultado.
Runs em modo treino/seed, com trecho forçado, com arquivos do jogo alterados ou com a integração
incompleta saem marcadas como **inválidas**, no arquivo e no overlay. Runs com um ajuste de colisão do
ThirdRail ligado (ex.: "traseira dos trens precisa") saem como **MODIFIED BY TR**, com o ajuste descrito
no arquivo, para que quem modera decida se ele vale na categoria.

Para conferir uma run: menu **F1 → Runs gravadas** (ou "Abrir arquivo .trrun…"), ou pela linha de comando:

```bash
npm run trrun -- caminho/da/run.trrun          # resumo; saída 0 válida, 1 inválida, 2 não confiável, 3 modified by TR
npm run trrun -- caminho/da/run.trrun --events # inclui a linha do tempo completa
```

> **Importante — isto não é anti-cheat infalível.** O arquivo leva uma assinatura HMAC-SHA256
> que detecta edição manual (mudar moedas, tempo, modo…). A chave da assinatura está no próprio
> client, que é código aberto: quem estudar o código consegue gerar um arquivo forjado com
> assinatura válida, e um jogo modificado pode produzir eventos falsos. O `.trrun` **ajuda o
> moderador** (versão do jogo, modo, linha do tempo, inputs, chunks), mas não substitui o vídeo
> da run nem o julgamento de quem valida.

Detalhes, flags, estado de cada fase e checklist de teste: veja [PROGRESS.md](PROGRESS.md).
