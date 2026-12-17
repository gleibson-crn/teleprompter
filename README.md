# Teleprompter

## 👉 [Abrir o Teleprompter](https://gleibson-crn.github.io/teleprompter/)

**https://gleibson-crn.github.io/teleprompter/** — toque no link no celular. Para instalar, use o menu ⋮ do Chrome → **Instalar app**.

Teleprompter para celular em forma de **PWA**: você instala pelo navegador, sem loja de aplicativos, e ele funciona offline. É HTML, CSS e JS puro, sem build. A única biblioteca de terceiros é o detector de rosto (MediaPipe), guardado dentro do repositório. Os roteiros ficam só no aparelho (`localStorage`).

## Recursos

- Vários roteiros, com autosave, colar da área de transferência, excluir e contagem de palavras e tempo estimado.
- Rolagem automática com velocidade ajustável ao vivo (− / +).
- **Pausar a gravação** sem encerrar o vídeo:
  - durante a gravação aparece o botão de pausar, ao lado do de parar;
  - pausado, o vídeo e o texto param e você arrasta o texto para voltar;
  - continuar retoma na hora, sem contagem, do ponto exato em que pausou, e segue no mesmo arquivo;
  - o tempo parado não entra no vídeo nem no cronômetro;
  - **trocar de câmera** (frontal ⇄ traseira): botão ao lado do X. Com a câmera aberta e sem gravar, funciona no APK e no navegador. No APK também funciona com a gravação pausada: o vídeo continua no mesmo arquivo, sem precisar encerrar. Gravando, o botão some, porque a troca só acontece com o vídeo parado, para não sair um tranco no meio da fala. Também some na tela do vídeo pronto, enquanto a voz e o vertical são gerados. No navegador (PWA) não há troca durante a gravação.
  - não há botão de voltar ao início: arraste o texto (no teclado, Home).
- Na leitura, o play amarelo ou um toque inicia/pausa a rolagem. Arrastar posiciona o texto.
- **Configurações** (engrenagem), salvas no aparelho. Aba **Texto**:
  - tamanho da fonte;
  - margens;
  - linha de leitura (posição e liga/desliga);
  - contagem regressiva;
  - texto centralizado;
  - espelhamento horizontal e vertical (para teleprompter com vidro).
- **Modo câmera:**
  - só gravar, pausar e parar: não há play de teste, e o toque no texto não inicia nada (arrastar ainda posiciona);
  - a engrenagem abre as abas **Texto** e **Câmera e áudio**;
  - a tela **Gravação pronta** cabe inteira, sem rolagem: o vídeo encolhe para caber os botões Descartar, Compartilhar e Salvar (só ícones) numa linha;
  - preview da câmera, com o texto perto da lente: no topo com o celular em pé, e na lateral do lado da lente com o celular deitado;
  - gravação de áudio e vídeo **sem o texto**;
  - o vídeo é salvo em MP4 quando o navegador suporta (WebM nos demais) ou enviado pelo compartilhar.
- **Vertical inteligente (9:16):**
  - com o celular deitado, a câmera grava em 1080p e o preview mostra ao vivo o recorte vertical que **acompanha o seu rosto**;
  - com o celular **em pé**, a câmera já entrega o quadro vertical: o app grava um vídeo só, em resolução cheia, e não procura o rosto (não há o que recortar);
  - ao parar, você recebe **dois vídeos**: o horizontal (1920×1080) e o vertical (608×1080), gerado logo depois da gravação (leva mais ou menos a duração do vídeo; mantenha o app aberto);
  - durante a gravação só o horizontal é codificado (mais leve); o vertical gerado antecipa o movimento em 0,2 s, compensando o atraso do acompanhamento;
  - o recorte usa suavização e zona morta para não tremer; o detector de rosto roda numa thread separada (Web Worker), sem travar a tela;
  - o painel Câmera e áudio mostra o desempenho ao vivo (fps do preview, detector e tempo de detecção);
  - o detector de rosto (MediaPipe, ~12 MB) é baixado na 1ª vez que você liga o modo e depois funciona offline.
- **Câmera e áudio** (engrenagem → aba Câmera e áudio, na tela da câmera):
  - câmera frontal (padrão) ou traseira (para quando outra pessoa grava ou o texto não é lido na tela), resolução 720p/1080p e 30/60 fps;
  - zoom, exposição, foco manual e lanterna, que só aparecem se o aparelho suportar;
  - grade de terços e guia vertical 9:16;
  - escolha do microfone (interno, com fio, USB);
  - modo **Voz** (redução de ruído, corte de grave, clareza, compressor) ou **Cru**;
  - ganho de até +20 dB com limitador que impede estourar;
  - opção de silenciar o fundo nas pausas (noise gate);
  - medidor de nível;
  - **teste de microfone** de 5 s com comparação entre som cru e tratado.
  - **diagnóstico de gravação** (8 s, nada é salvo): mostra o codificador de vídeo (hardware × software), quadros reais da câmera e do arquivo, maior buraco entre quadros e travadas da tela; botão Copiar para enviar o relatório.
- A tela não apaga durante a leitura (Wake Lock).
- **Bastão de selfie / disparador Bluetooth** (APK): o botão do controle funciona como o play. Na leitura, inicia e pausa a rolagem; na câmera, grava, pausa e continua. Esses controles mandam Volume +/− (ou Câmera, Play/Pause); com o teleprompter aberto o app usa a tecla em vez de mudar o volume, e fora dele o volume volta ao normal. Se o controle mandar duas teclas por clique, o app conta uma só. No navegador (PWA) o Android não entrega as teclas de volume à página.
- Teclado ou pedal Bluetooth:
  - espaço inicia ou pausa a rolagem (no modo câmera: inicia a gravação, pausa e continua);
  - ↑ e ↓ mudam a velocidade;
  - PgUp/PgDn e ←/→ saltam pelo texto.
- Importar e exportar roteiros (`.json` com todos, ou `.txt` avulso). Exporte de vez em quando como backup.

## Instalar no celular (Android / Chrome)

1. Abra a URL do app no Chrome.
2. Menu ⋮ → **Instalar app** ou **Adicionar à tela inicial**.
3. Pronto: o app abre como aplicativo e funciona sem internet.

## APK Android (gravação nativa)

Em aparelhos onde o Chrome não usa o codificador de vídeo do chip, use o **APK**. Exemplo: no moto g41, o PWA gravava ~4 fps em 1080p.

A interface é a mesma, mas a câmera, o preview e a gravação são **nativos** (CameraX):
- 1080p/720p a 30 fps (60 se o aparelho suportar); o seletor trava o que a câmera escolhida não grava;
- áudio do microfone;
- zoom;
- arquivo sem espelhar.
- **Vertical inteligente** nativo: com o celular deitado, o detector de rosto do Android (ML Kit, roda no aparelho) move uma janela 9:16 no preview acompanhando você. Ao parar, o app gera o vertical a partir do horizontal com o codificador de hardware (Media3). Você recebe os dois: 1920×1080 + 608×1080 (ou 1280×720 + 400×720 na câmera de 720p). Em pé, sai um vídeo só.

- **Tratamento de voz** (engrenagem → Câmera e áudio → Áudio): **Leve** (padrão), **Forte** ou **Desligado**.
- **Gravação nunca se perde** (APK): enquanto o vídeo não for salvo, compartilhado ou descartado, ele fica esperando. Se o app fechar (ou você sair da tela), ao abrir de novo a tela "Gravação pronta" volta sozinha, e a voz tratada e o vertical que não terminaram continuam de onde pararam (o caminho do recorte fica guardado ao lado do vídeo).
- **Onde salvar os vídeos** (APK; engrenagem → Câmera e áudio): por padrão, o botão Salvar grava na galeria (`Movies/Teleprompter`). Em **Escolher pasta** você seleciona qualquer pasta pelo seletor do Android (inclusive cartão SD); a permissão fica guardada. Se a pasta for apagada ou o acesso cair, o vídeo vai para a galeria e o app avisa. **Usar a galeria** volta ao padrão. No navegador (PWA) quem decide a pasta do download é o próprio navegador.
- **Nome do vídeo ao salvar**: o botão Salvar pergunta o nome, já preenchido com o título do roteiro (e "horizontal"/"vertical" quando há os dois). A extensão (`.mp4`) fica fixa ao lado do campo e o app sempre a coloca, então não é preciso renomear depois nem lembrar da extensão. Caracteres que o Windows não aceita (`\ / : * ? " < > |`) viram espaço. Com o campo vazio, o nome fica `teleprompter-AAAAMMDD-HHMMSS.mp4`.
  - Aplicado depois de gravar, numa cópia: o vídeo é copiado sem recodificar e só o áudio é refeito. Se houver vertical, ele sai do original com o mesmo tratamento.
  - A cadeia é:
    - passa-altas em 80 Hz, que tira ronco e vento;
    - redução de ruído espectral (Wiener). Para não robotizar, nenhuma frequência cai mais que 12 dB no Leve ou 18 dB no Forte;
    - compressor e limitador em −1 dBFS.
  - O tamanho é exatamente o do original, então a voz não fica fora de sincronia com o vídeo.
  - Na tela do vídeo você alterna **Voz tratada × Original** no mesmo ponto e salva o que preferir.
  - Se o tratamento falhar, o original continua e o botão vira **Tratar de novo**. O vertical faz igual, com **Gerar de novo**. O aviso e os detalhes do vídeo mostram o motivo da falha, que serve de diagnóstico.
- **Microfone externo** (lapela com receptor USB‑C, fone com fio):
  - **Microfone → Lapela / externo quando conectado** (padrão) ou **Do celular**.
  - A câmera do Android pede o áudio como filmadora, e o sistema manda esse pedido para o microfone **do celular** mesmo com um USB ligado.
  - Por isso, no modo Lapela/externo, o app pede à câmera a fonte **MIC**, que o Android leva para o microfone USB ou com fio quando há um conectado. O áudio sai no mesmo arquivo do vídeo, já sincronizado.
  - Os detalhes do vídeo mostram o microfone que gravou de fato (lido do Android durante a gravação).
  - Testes sem aparelho: [VoiceDspTest.java](android/app/src/test/java/io/github/gleibsoncrn/teleprompter/VoiceDspTest.java). Rodam no CI, que publica amostras WAV (original, leve e forte) no artefato `amostras-voz`.

Ao terminar, a tela mostra a resolução, o fps real, o codificador, o microfone e se a voz está tratada.

Ainda não existem no APK (ficam escondidos):
- escolher outro microfone pelo app, ganho manual e silenciar o fundo nas pausas;
- teste de microfone de 5 s;
- diagnóstico.

Para esses recursos, use o PWA por enquanto.

**Instalar (sem loja):**
1. Uma vez só: Configurações → Sistema → **Opções do desenvolvedor** → permitir apps de **desenvolvedores não verificados**. É a regra do Android em vigor desde 30/09/2026 no Brasil, com uma espera única de 24 h.
2. Abra a [página de Releases](https://github.com/gleibson-crn/teleprompter/releases) no celular, baixe o `.apk` da versão mais nova e toque nele para instalar.
3. **Atualizações:** ao abrir, o app consulta as Releases. Se houver versão nova, mostra o aviso uma vez e deixa o botão **Atualizar** no topo da lista (se o aviso for fechado sem querer, é só tocar nele; com o app aberto em segundo plano, ele confere de novo ao voltar, no máximo a cada 30 min). Ao atualizar, baixa o APK e abre o instalador do Android; você só toca em **Instalar**. App fora da loja não pode se atualizar sem esse toque. Na 1ª vez, o Android pede para **permitir instalar apps desta fonte** (o Teleprompter); depois de liberar, volte ao app e a instalação continua. Os roteiros continuam. A versão instalada aparece ao lado do nome, no topo da lista (ex.: `v1.0.18`; no navegador, `web v31`, a versão do pacote web).

**Roteiros:**
- O APK guarda os roteiros separados do PWA.
- Para levar os roteiros: no PWA, **Exportar** (gera um `.json`); no APK, **Importar** esse arquivo.
- No APK, Exportar grava em **Downloads**.
- Os vídeos salvos vão para a galeria em **Movies/Teleprompter**.

**Publicar uma versão do APK:** crie e envie uma tag `v*`, por exemplo `git tag v1.0.1` seguido de `git push origin v1.0.1`. O workflow [android.yml](.github/workflows/android.yml) compila, assina, confere o certificado e cria a Release. Todo push na main também gera o APK como artefato da execução.

**Assinatura:**
- O keystore fica **fora do repositório**, em `%USERPROFILE%\.android-keys\teleprompter\`, com a senha em `LEIA-SENHA.txt`.
- No GitHub ficam os secrets `ANDROID_KEYSTORE_B64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` e `ANDROID_KEY_PASSWORD`, mais a variável `EXPECTED_CERT_SHA256`.
- **Guarde uma cópia do keystore.** Sem ele, uma nova versão não instala por cima: é preciso desinstalar e os roteiros se perdem.

**Estrutura do APK:**
- `package.json` e `capacitor.config.json`: configuração do Capacitor.
- `tools/build-web.mjs`: copia o site para `www/`.
- `android/`: projeto nativo. O plugin fica em `android/app/src/main/java/io/github/gleibsoncrn/teleprompter/TeleprompterCameraPlugin.java`.
- `js/native.js`: ponte da página com o plugin; no navegador não faz nada.
- Ícones do Android: `node tools/make-icons.mjs`.

## Rodar localmente

```bash
npx http-server -c-1 .
```

Câmera, service worker e Wake Lock exigem HTTPS ou `localhost`.

## Publicar nova versão

1. Altere os arquivos.
2. **Incremente `VERSION` em [sw.js](sw.js).** Sem isso, os celulares continuam com a versão em cache. Se criar arquivo novo, adicione-o a `ASSETS`. Os arquivos de `vendor/` não entram em `ASSETS`: eles têm cache próprio, preenchido no 1º uso. Se trocar a versão do MediaPipe, mude também `VENDOR_CACHE`.
3. Faça commit e push na `main`. O GitHub Pages publica sozinho, sem Actions.
4. No celular, aparece o aviso "Nova versão disponível". Toque nele para atualizar.

## Estrutura

| Arquivo | Papel |
|---|---|
| `index.html` | As 3 telas: lista, editor e teleprompter |
| `css/app.css` | Estilos (tema escuro, mobile-first) |
| `js/app.js` | Rotas (hash), lista, editor, ajustes, importar/exportar, registro do SW |
| `js/prompter.js` | Rolagem, gestos, contagem, Wake Lock, layout da câmera, painel Câmera e áudio, gravação |
| `js/capture.js` | Abre câmera e microfone, decide o que é gravado, controles de câmera, teste de microfone |
| `js/audio.js` | Cadeia de áudio (Web Audio): filtro, presença, compressor, ganho, noise gate, limitador, medidor |
| `js/native.js` | Ponte com o APK (Capacitor): câmera/gravação nativas; no navegador não faz nada |
| `js/diag.js` | Diagnóstico de gravação (codificadores, quadros do MP4, travadas) |
| `js/face-worker.js` | Detector de rosto (MediaPipe) num Web Worker, fora da thread que desenha a tela |
| `js/reframe.js` | Vertical inteligente: preview 9:16, acompanhamento do rosto, caminho do recorte e geração do vertical após a gravação |
| `vendor/mediapipe/` | MediaPipe Tasks Vision 0.10.34 + modelo BlazeFace (Apache-2.0), carregado sob demanda |
| `js/store.js` | Persistência em `localStorage` |
| `js/icons.js` | Ícones [Lucide](https://lucide.dev) (ISC) |
| `sw.js` | Cache offline e atualização |
| `tools/make-icons.mjs` | Gera os PNGs do ícone (`node tools/make-icons.mjs`) |
