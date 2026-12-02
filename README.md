# ThirdRail

Client desktop de speedrun (Electron + TypeScript) para o jogo **Subway Surfers Web**:
janela limpa (sem anúncios nem analytics), FPS destravado, integração com o **LiveSplit**,
seed fixa, treino no coin e separação clara entre run válida e treino.

ThirdRail não é afiliado ao jogo nem aos seus donos. Os arquivos do jogo **não fazem parte
deste repositório nem do instalador**: o client baixa a build oficial (CDN do Poki) para o
cache do usuário na primeira execução.

```bash
npm install
npm start            # abre o client (baixa a build na 1ª vez)
npm run validate     # testes headless
```

Detalhes, flags, estado de cada fase e checklist de teste: veja [PROGRESS.md](PROGRESS.md).
