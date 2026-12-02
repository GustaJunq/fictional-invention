# Subway Speedrun Client

Client desktop (Electron + TypeScript) para speedrun de **Subway Surfers Web**:
janela limpa (sem anúncios nem analytics), FPS destravado, HUD e integração com o **LiveSplit**.

Os arquivos do jogo **não fazem parte deste repositório**: o client baixa a build oficial
(CDN do Poki) para `./cache` na primeira execução.

```bash
npm install
npm start            # abre o client (baixa a build na 1ª vez)
npm run validate     # testes headless
```

Detalhes, flags, estado de cada fase e checklist de teste: veja [PROGRESS.md](PROGRESS.md).
