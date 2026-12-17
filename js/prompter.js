// Motor do teleprompter: rolagem por tempo (independe do FPS), gestos, contagem
// regressiva, Wake Lock e — no modo câmera — preview + gravação (horizontal + vertical gerado).
import { icon } from './icons.js';
import { createCapture, pickMime } from './capture.js';
import { cropSize, renderVertical } from './reframe.js';
import { runDiagnostics } from './diag.js';
import { isNative, NativeCam, createNativeCapture, fileUrl } from './native.js';

const $ = (id) => document.getElementById(id);
const LINE_HEIGHT = 1.35;

export function createPrompter({ getSettings, setSetting, toast, ask }) {
  const view = $('view-prompter');
  const stage = $('stage');
  const inner = $('stage-inner');
  const text = $('prompt-text');
  const controls = $('controls');
  const btnToggle = $('btn-toggle');
  const btnRec = $('btn-rec');
  const btnRecPause = $('btn-rec-pause');
  const btnRecCam = $('btn-rec-cam');
  let switching = false; // troca de câmera em andamento
  const progressBar = $('progress-bar');
  const countdownEl = $('countdown');
  const video = $('cam-video');
  const canvas = $('cam-canvas');

  let pos = 0;
  let maxPos = 0;
  let playing = false;
  let lastT = 0;
  let raf = 0;
  let countdownTimer = 0;
  let active = false;
  let cameraMode = false;
  let recorder = null;
  let recChunks = [];
  let recStart = 0;
  let recTimer = 0;
  // Pausa da gravação (o arquivo continua o mesmo; o tempo parado não entra nele nem no cronômetro).
  let recPaused = false;
  let recPausedMs = 0;
  let recPauseAt = 0;
  let recVertical = null; // gravação no Vertical inteligente: { end() → caminho do recorte }
  let recFps = 30;
  // Resultado: blobs por formato ('h' horizontal, 'v' vertical) e o formato exibido.
  let recBlobs = {};
  let recSel = 'h';
  let renderAbort = null;
  let recInfo = null; // diagnóstico do caminho do recorte da última gravação
  // APK: gravação nativa em andamento e o arquivo pronto ({ path, width, height, fpsReal, encoder… }).
  let nativeRec = false;
  // { h: arquivo horizontal, v: vertical (quando gerado) } — cada um { path, width, height, fpsReal, encoder… }
  let recNative = null;
  let curScriptId = null; // roteiro aberto (a gravação pendente volta nele)
  let curTitle = '';
  let recNativeShared = false;
  let recVoice = 't'; // APK: 't' voz tratada | 'o' original (horizontal)
  let wakeLock = null;
  let meterTimer = 0;
  let restarting = false;
  let camOk = false; // câmera aberta e funcionando (mostra o botão de trocar)

  const capture = isNative ? createNativeCapture({
    video, getSettings, setSetting, toast, ask,
    onFinished: (r) => nativeFinished(r), // app foi para segundo plano gravando
    onReframe: () => positionOverlay(), // janela 9:16 acompanha o rosto no preview
  }) : createCapture({
    video, canvas, getSettings, setSetting, toast,
    onFrameResize: () => positionOverlay(),
    onReframeStatus: (st) => {
      const el = $('reframe-status');
      el.hidden = st === 'ready';
      el.textContent = st === 'loading' ? 'Carregando detector de rosto…' : st === 'error' ? 'Detector de rosto indisponível — recorte centralizado.' : '';
      if (st === 'error') setTimeout(() => { el.hidden = true; }, 4000);
    },
  });

  // ---------- Layout ----------
  function applySettings() {
    const s = getSettings();
    const root = document.documentElement.style;
    root.setProperty('--font-size', s.fontSize + 'px');
    root.setProperty('--margin', s.margin + 'vw');
    root.setProperty('--guide-pos', s.guidePos + '%');
    root.setProperty('--align', s.center ? 'center' : 'left');
    inner.classList.toggle('mirror-h', s.mirrorH);
    inner.classList.toggle('mirror-v', s.mirrorV);
    $('guide').hidden = !s.guide;
    $('speed-value').textContent = s.speed;
    capture.applyAudio(s);
    updateCameraClasses();
    layout();
    // Trocou câmera/resolução/microfone com a câmera aberta (e sem gravar): reabre.
    if (cameraMode && capture.needsRestart() && !isRecording()) restartCamera();
  }

  function updateCameraClasses() {
    const s = getSettings();
    const type = screen.orientation?.type || '';
    const landscape = type ? type.startsWith('landscape') : innerWidth > innerHeight;
    view.classList.toggle('landscape', landscape);
    // landscape-primary: topo do aparelho (lente frontal) à esquerda.
    view.classList.toggle('lens-right', type === 'landscape-secondary');
    view.classList.toggle('vertical', cameraMode && capture.isVertical());
    view.classList.toggle('rear', s.facing === 'environment');
    $('grid').hidden = !s.grid;
    // APK no Vertical inteligente: a guia 9:16 vira a janela do recorte (escurece o resto).
    const mask = capture.maskCenter?.() ?? null;
    $('guide916').classList.toggle('mask', mask !== null);
    $('guide916').hidden = !(mask !== null || (s.guide916 && !capture.isVertical()));
    $('frame-overlay').hidden = !cameraMode || !capture.active() || (!s.grid && $('guide916').hidden);
    positionOverlay();
  }

  /** Posiciona grade/guia sobre a área visível do preview (considera object-fit). */
  function positionOverlay() {
    const ov = $('frame-overlay');
    if (ov.hidden) return;
    const vertical = capture.isVertical();
    const el = vertical ? canvas : video;
    const { w: iw, h: ih } = capture.videoSize();
    if (!iw || !ih) return;
    const r = el.getBoundingClientRect();
    const scale = (vertical ? Math.min : Math.max)(r.width / iw, r.height / ih);
    const cw = iw * scale;
    const ch = ih * scale;
    const left = Math.max(r.left, r.left + (r.width - cw) / 2);
    const top = Math.max(r.top, r.top + (r.height - ch) / 2);
    const right = Math.min(r.right, r.left + (r.width + cw) / 2);
    const bottom = Math.min(r.bottom, r.top + (r.height + ch) / 2);
    Object.assign(ov.style, { left: left + 'px', top: top + 'px', width: right - left + 'px', height: bottom - top + 'px' });
    // Guia 9:16: o recorte máximo da fonte, centralizado, em coordenadas de tela.
    const crop = cropSize(iw, ih);
    const g = $('guide916').style;
    g.width = crop.w * scale + 'px';
    g.height = crop.h * scale + 'px';
    const gw = crop.w * scale;
    const mask = capture.maskCenter?.() ?? null;
    if (mask === null) g.left = (r.left + r.width / 2 - left) - gw / 2 + 'px';
    else {
      const frameLeft = (r.left + r.width / 2 - left) - cw / 2;
      g.left = Math.max(frameLeft, Math.min(frameLeft + cw - gw, frameLeft + mask * cw - gw / 2)) + 'px';
    }
    g.top = (r.top + r.height / 2 - top) - (crop.h * scale) / 2 + 'px';
  }

  function layout() {
    if (!active) return;
    const ratio = maxPos > 0 ? pos / maxPos : 0;
    const s = getSettings();
    const h = stage.clientHeight;
    const line = s.fontSize * LINE_HEIGHT;
    // Primeira linha começa centrada na linha de leitura; a última pode chegar até ela.
    text.style.paddingTop = Math.max(0, h * s.guidePos / 100 - line / 2) + 'px';
    text.style.paddingBottom = Math.max(0, h * (1 - s.guidePos / 100) - line / 2) + 'px';
    maxPos = Math.max(0, text.offsetHeight - h);
    setPos(ratio * maxPos);
  }

  function setPos(p) {
    pos = Math.min(Math.max(p, 0), maxPos);
    // Alinha ao pixel físico da tela: evita reamostrar o texto a cada quadro.
    const dpr = window.devicePixelRatio || 1;
    text.style.transform = `translate3d(0, ${-Math.round(pos * dpr) / dpr}px, 0)`;
    progressBar.style.width = (maxPos ? (pos / maxPos) * 100 : 0) + '%';
  }

  // ---------- Rolagem ----------
  function tick(t) {
    const dt = Math.min((t - lastT) / 1000, 0.1);
    lastT = t;
    const s = getSettings();
    setPos(pos + (s.speed * s.fontSize / 10) * dt);
    if (pos >= maxPos) return pause();
    raf = requestAnimationFrame(tick);
  }

  function start() {
    playing = true;
    renderState();
    lastT = performance.now();
    raf = requestAnimationFrame(tick);
  }

  function play() {
    if (playing || countdownTimer) return;
    if (pos >= maxPos) setPos(0);
    const secs = getSettings().countdown;
    if (pos > 0 || secs <= 0) return start();
    let n = secs;
    countdownEl.textContent = n;
    countdownEl.hidden = false;
    countdownTimer = setInterval(() => {
      n--;
      if (n > 0) { countdownEl.textContent = n; return; }
      cancelCountdown();
      start();
    }, 1000);
    renderState();
  }

  function cancelCountdown() {
    clearInterval(countdownTimer);
    countdownTimer = 0;
    countdownEl.hidden = true;
    renderState();
  }

  function pause() {
    cancelAnimationFrame(raf);
    playing = false;
    renderState();
  }

  function toggle() {
    if (countdownTimer) return cancelCountdown();
    if (recPaused) return resumeRec(); // pedal/teclado: continua a gravação
    // Modo câmera: não há leitura de teste — o pedal/espaço grava e pausa a gravação.
    if (cameraMode && capture.active()) return isRecording() ? toggleRecPause() : toggleRecording();
    playing ? pause() : play();
  }

  function renderState() {
    btnToggle.innerHTML = icon(playing ? 'pause' : 'play');
    // No modo câmera os controles ficam sempre visíveis (botão de parar a gravação).
    controls.classList.toggle('hide', !cameraMode && (playing || !!countdownTimer));
  }

  function changeSpeed(delta) {
    const s = getSettings();
    setSetting('speed', Math.min(40, Math.max(1, s.speed + delta)));
    $('speed-value').textContent = getSettings().speed;
  }

  // ---------- Gestos: toque = play/pausa, arrastar = posicionar ----------
  const sheets = ['settings', 'av'];
  let drag = null;
  stage.addEventListener('pointerdown', (e) => {
    const open = sheets.find((id) => !$(id).hidden);
    if (open) { $(open).hidden = true; return; }
    if (!$('rec-result').hidden) return;
    drag = { y: e.clientY, pos, moved: false, wasPlaying: playing };
    stage.setPointerCapture(e.pointerId);
  });
  stage.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dy = (e.clientY - drag.y) * (getSettings().mirrorV ? -1 : 1);
    if (!drag.moved && Math.abs(dy) > 8) {
      drag.moved = true;
      if (playing) pause();
    }
    if (drag.moved) setPos(drag.pos - dy);
  });
  stage.addEventListener('pointerup', () => {
    if (!drag) return;
    const { moved, wasPlaying } = drag;
    drag = null;
    // Modo câmera: o toque não mexe na rolagem/gravação (só os botões); arrastar ajusta o texto.
    if (!moved && !recPaused && !cameraMode) toggle();
    else if (wasPlaying) start();
  });
  stage.addEventListener('pointercancel', () => { drag = null; });
  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    setPos(pos + e.deltaY * (getSettings().mirrorV ? -1 : 1));
  }, { passive: false });

  // Disparo remoto (pedal, teclado, bastão de selfie): na leitura = play/pausa; na câmera = gravar/pausar.
  // Alguns disparadores mandam duas teclas por clique (ex.: Volume + e Enter) quase juntas: 250 ms juntam as duas.
  let lastTrigger = 0;
  function remoteTrigger() {
    if (!active || !$('rec-result').hidden || Date.now() - lastTrigger < 250) return;
    lastTrigger = Date.now();
    toggle();
  }
  // APK: bastão de selfie Bluetooth chega como Volume +/−, Câmera ou Play/Pause (capturados no nativo).
  if (isNative) NativeCam.addListener('remoteKey', () => remoteTrigger());

  // Teclado / pedal Bluetooth
  document.addEventListener('keydown', (e) => {
    if (!active || e.target.closest?.('input, textarea, select')) return;
    const page = stage.clientHeight * 0.4;
    switch (e.key) {
      case ' ': case 'Enter': case 'MediaPlayPause': case 'AudioVolumeUp': case 'AudioVolumeDown': remoteTrigger(); break;
      case 'ArrowUp': changeSpeed(1); break;
      case 'ArrowDown': changeSpeed(-1); break;
      case 'PageDown': case 'ArrowRight': setPos(pos + page); break;
      case 'PageUp': case 'ArrowLeft': setPos(pos - page); break;
      case 'Home': setPos(0); break;
      default: return;
    }
    e.preventDefault();
  });

  // ---------- Wake Lock / tela cheia / orientação ----------
  async function lockScreen() {
    if (isNative) { NativeCam.keepAwake({ on: true }).catch(() => {}); return; }
    try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* sem suporte */ }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && active) lockScreen();
    else if (document.visibilityState === 'hidden' && playing) pause();
  });
  const onResize = () => { if (!active) return; updateCameraClasses(); layout(); };
  window.addEventListener('resize', onResize);
  screen.orientation?.addEventListener('change', onResize);
  video.addEventListener('resize', () => positionOverlay());

  // ---------- Câmera ----------
  async function startCamera() {
    const ok = await capture.start();
    camOk = ok;
    renderCamBtn();
    setSheetTabs(ok);
    $('meter').hidden = !ok || isNative; // no APK o áudio ainda não passa pela página
    clearInterval(meterTimer);
    if (ok) meterTimer = setInterval(renderMeter, 70);
    updateCameraClasses();
    layout();
    if (!$('av').hidden) renderAv();
    return ok;
  }

  /** Com a câmera ligada, a engrenagem mostra as abas Texto | Câmera e áudio. */
  function setSheetTabs(on) {
    for (const t of document.querySelectorAll('.sheet-tabs')) t.hidden = !on;
  }

  async function restartCamera() {
    if (restarting) return;
    restarting = true;
    capture.stop();
    await startCamera();
    restarting = false;
    // Algo mudou durante a reabertura? Reabre de novo com o estado atual.
    if (cameraMode && capture.needsRestart()) restartCamera();
  }

  function stopCamera() {
    clearInterval(meterTimer);
    capture.stop();
    camOk = false;
    renderCamBtn();
    $('meter').hidden = true;
    setSheetTabs(false);
    $('reframe-status').hidden = true;
    updateCameraClasses();
  }

  function renderMeter() {
    // Desempenho do Vertical inteligente, ao vivo no painel (para diagnosticar travadas).
    const rf = capture.reframeState();
    const perf = $('perf-info');
    perf.hidden = !rf;
    if (rf && !$('av').hidden) {
      perf.textContent = `Desempenho: preview ${rf.fps || '–'} fps · detector ${rf.engine || 'carregando'}${rf.detectMs ? ` · ${rf.detectMs} ms` : ''}`;
    }
    const lv = capture.level();
    if (!lv) return;
    // -60 dBFS → 0%, 0 dBFS → 100%
    const pct = Math.max(0, Math.min(100, ((lv.peak + 60) / 60) * 100));
    const clip = lv.peak > -1;
    for (const el of [$('meter').firstElementChild, $('meter-wide-fill')]) {
      el.style.setProperty('--level', pct + '%');
      el.classList.toggle('clip', clip);
    }
  }

  // ---------- Painel Câmera e áudio ----------
  /** APK: pasta onde o botão Salvar grava (escolhida pelo seletor do Android) ou a galeria. */
  function renderSaveDir() {
    const dir = getSettings().saveDir;
    $('save-dir').innerHTML = '';
    $('save-dir').append(dir?.uri ? 'Salvar grava em: ' : 'Salvar grava na galeria: ', Object.assign(document.createElement('strong'), { textContent: dir?.uri ? dir.name : 'Movies/Teleprompter' }));
    $('btn-folder-default').hidden = !dir?.uri;
  }

  async function renderAv() {
    $('av-locked').hidden = !isRecording();
    for (const el of $('av').querySelectorAll('[data-restart]')) el.disabled = isRecording();

    // Microfones (os nomes só aparecem depois da permissão).
    const sel = $('mic-select');
    const mics = await capture.listMics().catch(() => []);
    const s = getSettings();
    sel.replaceChildren(new Option('Padrão do sistema', ''), ...mics
      .filter((m) => m.deviceId && m.deviceId !== 'default')
      .map((m, i) => new Option(m.label || `Microfone ${i + 1}`, m.deviceId)));
    sel.value = s.micId;
    if (sel.value !== s.micId) sel.value = '';

    if (isNative) capture.nativeMic().then((m) => { $('native-mic').textContent = micText(m); });
    renderSaveDir();

    const info = capture.micInfo();
    $('mic-info').textContent = info
      ? `Em uso: ${info.label || 'microfone'}${info.sampleRate ? ` · ${Math.round(info.sampleRate / 1000)} kHz` : ''} · redução de ruído do aparelho: ${info.noiseSuppression ? 'ligada' : 'desligada'}`
      : '';

    // Controles que o aparelho suporta.
    const box = $('cam-controls');
    box.replaceChildren(...capture.controls().map((c) => {
      const label = document.createElement('label');
      if (c.type === 'toggle') {
        label.className = 'toggle';
        const input = Object.assign(document.createElement('input'), { type: 'checkbox', checked: c.value });
        input.addEventListener('change', () => capture.setControl(c.name, input.checked));
        label.append(input, c.label);
      } else {
        label.className = 'field';
        const out = document.createElement('output');
        out.textContent = c.fmt(c.value);
        const input = Object.assign(document.createElement('input'), { type: 'range', min: c.min, max: c.max, step: c.step || 'any', value: c.value });
        input.addEventListener('input', () => { out.textContent = c.fmt(input.value); capture.setControl(c.name, Number(input.value)); });
        label.append(c.label + ' ', out, input);
      }
      return label;
    }));
  }

  // ---------- Diagnóstico de gravação ----------
  let diagRunning = false;
  async function runDiag() {
    if (!capture.active() || isRecording() || renderAbort || diagRunning) {
      toast(isRecording() ? 'Pare a gravação antes do diagnóstico.' : 'Abra a câmera para o diagnóstico.');
      return;
    }
    diagRunning = true;
    const btn = $('btn-diag');
    const label = btn.lastChild;
    const original = label.textContent;
    btn.disabled = true;
    btnRec.disabled = true;
    $('diag-result').hidden = true;
    try {
      await capture.resumeAudio();
      const text = await runDiagnostics({
        capture, video, settings: getSettings(),
        onStatus: (msg) => { label.textContent = msg; },
      });
      $('diag-out').textContent = text;
      $('diag-result').hidden = false;
    } catch (e) {
      toast('O diagnóstico falhou: ' + (e?.message || e));
    } finally {
      label.textContent = original;
      btn.disabled = false;
      btnRec.disabled = false;
      diagRunning = false;
    }
  }
  async function copyDiag() {
    try {
      await navigator.clipboard.writeText($('diag-out').textContent);
      toast('Diagnóstico copiado. Cole na conversa.');
    } catch {
      toast('Não deu para copiar. Toque e segure no texto para selecionar.');
    }
  }

  let micTest = null;
  async function testMic() {
    if (!capture.active() || isRecording()) return;
    const btn = $('btn-mic-test');
    btn.disabled = true;
    $('mic-test-result').hidden = true;
    const label = btn.lastChild;
    const original = label.textContent;
    try {
      const { raw, processed } = await capture.testMic(5, (n) => { label.textContent = `Fale agora… ${n}`; });
      if (micTest) Object.values(micTest).forEach((u) => URL.revokeObjectURL(u));
      micTest = { raw: URL.createObjectURL(raw), processed: URL.createObjectURL(processed) };
      $('mic-test-result').hidden = false;
      playTest('processed');
    } catch {
      toast('Não foi possível testar o microfone.');
    } finally {
      label.textContent = original;
      btn.disabled = false;
    }
  }

  function playTest(which) {
    const a = $('mic-test-audio');
    a.pause();
    a.src = micTest[which];
    a.play().catch(() => {});
  }

  function stopTestAudio() {
    const a = $('mic-test-audio');
    a.pause();
    a.removeAttribute('src');
    a.load();
  }

  // ---------- Gravação ----------
  const isRecording = () => nativeRec || (!!recorder && recorder.state !== 'inactive');

  function startRecording() {
    if (isNative) {
      nativeRec = true;
      capture.recStart()
        .then((r) => { if (!r?.audio) toast('Gravando sem som (microfone sem permissão).'); })
        .catch((e) => { nativeRec = false; resetRecUi(); renderCamBtn(); toast('Não foi possível gravar: ' + (e?.message || e)); });
      showRecUi();
      return;
    }
    const rec = capture.recording();
    const mimeType = pickMime('video');
    recChunks = [];
    recVertical = rec.vertical;
    if (capture.isVertical() && !recVertical) toast('Celular em pé: o vídeo já sai na vertical.');
    recFps = rec.fps;
    recorder = new MediaRecorder(rec.stream, {
      ...(mimeType && { mimeType }),
      videoBitsPerSecond: rec.videoBitsPerSecond,
      audioBitsPerSecond: 128_000,
    });
    recorder.ondataavailable = (e) => e.data.size && recChunks.push(e.data);
    recorder.onstop = showRecording;
    // Sem timeslice: um único bloco no fim, em vez de picos de trabalho a cada segundo.
    // O caminho do recorte conta do start() (t = 0 do arquivo); o 'onstart' chega atrasado
    // enquanto o codificador inicia, e o vídeo já cobre esse intervalo.
    recVertical?.begin();
    recorder.start();
    showRecUi();
  }

  function showRecUi() {
    recStart = Date.now();
    recPaused = false;
    recPausedMs = 0;
    $('rec-badge').hidden = false;
    $('rec-time').textContent = '00:00';
    recTimer = setInterval(renderRecTime, 500);
    btnRec.classList.add('on');
    btnRec.innerHTML = icon('square');
    btnRec.setAttribute('aria-label', 'Parar gravação');
    // Gravando: o play amarelo sai; no lugar, pausar/continuar a GRAVAÇÃO.
    btnToggle.hidden = true;
    btnRecPause.hidden = false;
    renderRecPause();
    if (!$('av').hidden) renderAv();
  }

  function renderRecTime() {
    const paused = recPaused ? Date.now() - recPauseAt : 0;
    const s = Math.max(0, Math.floor((Date.now() - recStart - recPausedMs - paused) / 1000));
    const t = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    $('rec-time').textContent = recPaused ? `Pausado · ${t}` : t;
  }

  function renderRecPause() {
    btnRecPause.innerHTML = icon(recPaused ? 'video' : 'pause');
    btnRecPause.setAttribute('aria-label', recPaused ? 'Continuar gravação' : 'Pausar gravação');
    btnRecPause.classList.toggle('rec', recPaused);
    $('rec-badge').classList.toggle('paused', recPaused);
    renderCamBtn();
    renderRecTime();
  }

  function resetRecUi() {
    clearInterval(recTimer);
    $('rec-badge').hidden = true;
    $('rec-badge').classList.remove('paused');
    btnRec.classList.remove('on');
    btnRec.innerHTML = icon('video');
    btnRec.setAttribute('aria-label', 'Gravar');
    btnRecPause.hidden = true;
    btnToggle.hidden = cameraMode; // modo câmera: só gravar / pausar / parar
    recPaused = false;
    // Parou: o nativo ainda fecha o arquivo; o botão volta quando a gravação de fato termina.
    btnRecCam.hidden = true;
  }

  /**
   * Trocar frontal/traseira (botão ao lado do X): com a câmera aberta e sem gravar, em qualquer versão;
   * gravando, só no app e com a gravação PAUSADA (a troca não entra no vídeo). Gravando de verdade: some.
   */
  function renderCamBtn() {
    // Com a tela do vídeo aberta, não: a voz tratada e o vertical ainda podem estar sendo gerados.
    const can = cameraMode && camOk && $('rec-result').hidden && (isRecording() ? recPaused && !!capture.switchCamera : true);
    btnRecCam.hidden = !can;
  }

  async function switchCam() {
    if (switching || countdownTimer || restarting) return;
    if (!isRecording()) {
      const next = getSettings().facing === 'environment' ? 'user' : 'environment';
      setSetting('facing', next); // applySettings reabre a câmera com a outra lente
      toast(next === 'environment' ? 'Câmera traseira.' : 'Câmera frontal.');
      return;
    }
    if (!recPaused || !capture.switchCamera) return;
    switching = true;
    btnRecCam.disabled = true;
    btnRecPause.disabled = true;
    try {
      const f = await capture.switchCamera();
      updateCameraClasses();
      layout();
      toast(f === 'environment' ? 'Câmera traseira. Continue quando quiser.' : 'Câmera frontal. Continue quando quiser.');
    } catch (e) {
      toast(e?.message || 'Não foi possível trocar de câmera.');
    } finally {
      switching = false;
      btnRecCam.disabled = false;
      btnRecPause.disabled = false;
    }
  }

  /** Pausa/continua a GRAVAÇÃO (o vídeo segue no mesmo arquivo). */
  function toggleRecPause() {
    if (!isRecording()) return;
    if (recPaused) resumeRec();
    else pauseRec();
  }

  async function pauseRec() {
    if (recPaused) return;
    cancelCountdown();
    try {
      if (isNative) await capture.recPause();
      else recorder.pause();
    } catch (e) {
      toast('Não foi possível pausar: ' + (e?.message || e));
      return;
    }
    recVertical?.pause?.();
    recPaused = true;
    recPauseAt = Date.now();
    pause();
    renderRecPause();
    toast('Gravação pausada. Arraste o texto para voltar e toque no botão de gravar para continuar.');
  }

  /** Continua NA HORA, do ponto exato em que pausou (sem contagem: pedido do dono, 17/12). */
  let resuming = false;
  async function resumeRec() {
    if (!recPaused || countdownTimer || switching || resuming) return;
    resuming = true; // toque duplo / disparador repetido não chama o nativo duas vezes
    try {
      if (isNative) await capture.recResume();
      else recorder.resume();
    } catch (e) {
      toast('Não foi possível continuar: ' + (e?.message || e));
      return;
    } finally {
      resuming = false;
    }
    recVertical?.resume?.();
    recPausedMs += Date.now() - recPauseAt;
    recPaused = false;
    renderRecPause();
    if (pos < maxPos) start();
  }

  function stopRecording() {
    cancelCountdown();
    resetRecUi();
    if (isNative) {
      if (!nativeRec) return;
      capture.recStop().then(nativeFinished).catch((e) => { nativeRec = false; renderCamBtn(); toast('A gravação falhou: ' + (e?.message || e)); });
      return;
    }
    if (recorder?.state !== 'inactive') recorder?.stop();
  }

  /** APK: arquivo nativo pronto (parou pelo botão ou porque o app foi para segundo plano). */
  function nativeFinished(r) {
    nativeRec = false;
    resetRecUi();
    renderCamBtn();
    pause();
    if (!active) { if (r?.path) NativeCam.deleteFile({ path: r.path }).catch(() => {}); return; }
    if (!r?.ok) { toast('A gravação falhou.'); return; }
    // Voz: com tratamento ligado e áudio no arquivo, gera a cópia tratada (e o vertical já tratado).
    const voice = r.audioRate ? (getSettings().voice || 'leve') : 'off';
    showNativeResult({ h: r, voice, scriptId: curScriptId });
  }

  function showNativeResult(mine) {
    recNative = mine;
    recNativeShared = false;
    recVoice = mine.voice !== 'off' ? 't' : 'o';
    voiceTabs(recVoice);
    recInfo = { points: mine.h.pathPoints ?? 0, vertical: !!mine.h.vertical };
    $('rec-formats').hidden = !mine.h.vertical;
    $('rec-voice').hidden = mine.voice === 'off';
    $('rec-voice-t').disabled = !mine.t;
    $('rec-voice-label').textContent = 'Voz tratada';
    $('rec-tab-v').disabled = !mine.v;
    $('rec-v-label').textContent = 'Vertical';
    showFormat('h');
    $('rec-details').hidden = false;
    $('btn-rec-share').hidden = false;
    $('rec-result').hidden = false;
    renderCamBtn();
    savePending();
    postNative(mine);
  }

  // ---------- Gravação aguardando ação: sobrevive a sair da tela e a fechar o app ----------
  const PENDING_KEY = 'tp.pendingRec';
  function savePending() {
    if (!recNative || recNative.acted) return;
    const { h, t, v, voice, scriptId } = recNative;
    try { localStorage.setItem(PENDING_KEY, JSON.stringify({ h, t, v, voice, scriptId })); } catch { /* cheio */ }
  }
  const clearPending = () => localStorage.removeItem(PENDING_KEY);
  function readPending() {
    try { return JSON.parse(localStorage.getItem(PENDING_KEY) || 'null'); } catch { return null; }
  }

  /** Reabre a última gravação que ficou sem ação (salvar/compartilhar/descartar). */
  async function restorePending() {
    const p = readPending();
    if (!p?.h?.path) return false;
    const { kept = [] } = await NativeCam.cleanupRecordings({ keep: [p.h.path] }).catch(() => ({}));
    if (!kept.includes(p.h.path)) { clearPending(); return false; }
    if (!active || recNative) return false;
    showNativeResult(p);
    toast('Esta gravação ainda não foi salva.');
    return true;
  }

  /** Esconde a tela do vídeo SEM apagar: a gravação continua esperando (volta na próxima abertura). */
  function hideRecording() {
    renderAbort?.abort();
    renderAbort = null;
    const preview = $('rec-preview');
    preview.pause();
    preview.removeAttribute('src');
    preview.load();
    recNative = null;
    $('rec-details').hidden = true;
    $('rec-voice').hidden = true;
    $('rec-result').hidden = true;
    renderCamBtn();
  }

  /** Depois da gravação, um de cada vez (dois Transformers juntos pesam no aparelho): voz → vertical. */
  async function postNative(mine) {
    if (mine.voice !== 'off' && !mine.t) await treatNative(mine);
    if (recNative === mine && mine.h.vertical && !mine.v) await makeVerticalNative(mine);
    if (recNative === mine && cameraMode && capture.needsRestart()) restartCamera();
  }

  /** APK: cópia com a voz tratada (só o áudio é recodificado; o original fica guardado). */
  async function treatNative(mine) {
    const tab = $('rec-voice-t');
    const label = $('rec-voice-label');
    tab.disabled = true;
    label.textContent = 'Tratando 0%';
    renderAbort = { abort: () => capture.cancelVertical() };
    try {
      const t = await capture.treatAudio(mine.h.path, mine.voice, (f) => { if (recNative === mine) label.textContent = `Tratando ${Math.floor(f * 100)}%`; });
      if (recNative !== mine) { NativeCam.deleteFile({ path: t.path }).catch(() => {}); return; }
      mine.t = t;
      savePending();
      label.textContent = 'Voz tratada';
      tab.disabled = false;
      if (recSel === 'h' && recVoice === 't') showFormat('h', { keepTime: true });
      return true;
    } catch (e) {
      if (recNative === mine) {
        // O original continua; tocar no botão tenta de novo (antes ficava travado em "falhou").
        mine.tFail = errText(e, 'Não foi possível tratar a voz.');
        label.textContent = 'Tratar de novo';
        tab.disabled = false;
        showVoice('o');
        toast(mine.tFail + ' Ficou o som original. Toque em "Tratar de novo".');
      }
      return false;
    } finally {
      if (recNative === mine) renderAbort = null;
    }
  }

  /** APK: o vertical é gerado pelo app (Media3, codificador de hardware), com a mesma voz tratada. */
  async function makeVerticalNative(mine) {
    const tab = $('rec-tab-v');
    const label = $('rec-v-label');
    tab.disabled = true;
    label.textContent = 'Gerando 0%';
    renderAbort = { abort: () => capture.cancelVertical() };
    try {
      // Voz tratada falhou → vertical com o som original (igual ao que ficou no horizontal).
      const voice = mine.voice !== 'off' && mine.t ? mine.voice : 'off';
      const v = await capture.makeVertical(mine.h.path, (f) => { if (recNative === mine) label.textContent = `Gerando ${Math.floor(f * 100)}%`; }, voice);
      if (recNative !== mine) { NativeCam.deleteFile({ path: v.path }).catch(() => {}); return; }
      v.voice = voice;
      mine.v = v;
      savePending();
      label.textContent = 'Vertical';
      tab.disabled = false;
      toast('Vídeo vertical pronto.');
    } catch (e) {
      if (recNative === mine) {
        mine.vFail = errText(e, 'Não foi possível gerar o vertical.');
        label.textContent = 'Gerar de novo';
        tab.disabled = false;
        $('rec-details').textContent = nativeDetails(curNative());
        toast(mine.vFail + ' Toque em "Gerar de novo".');
      }
    } finally {
      if (recNative === mine) renderAbort = null;
    }
  }

  const errText = (e, fallback) => {
    const m = String(e?.message || '').trim();
    return m ? (/[.!?\]]$/.test(m) ? m : m + '.') : fallback;
  };

  /** Tocar em "Tratar de novo" / "Gerar de novo": um por vez, como no pós-gravação. */
  async function retryNative(kind) {
    const mine = recNative;
    if (!mine) return;
    if (renderAbort) { toast('Aguarde terminar o que está sendo gerado.'); return; }
    if (kind === 't') {
      delete mine.tFail;
      if (await treatNative(mine) && recNative === mine) showVoice('t');
    } else {
      delete mine.vFail;
      await makeVerticalNative(mine);
    }
  }

  const MIC_KIND = { usb: 'USB', fio: 'com fio', interno: 'do celular', bluetooth: 'Bluetooth', outro: 'externo' };
  function micText(m) {
    if (!m?.type) return 'Microfone: não identificado.';
    const rate = m.rate ? ` · ${Math.round(m.rate / 100) / 10} kHz` : '';
    const name = m.name && m.type !== 'interno' ? ` — ${m.name}` : '';
    if (getSettings().micSource === 'interno' && m.type !== 'interno') return 'Microfone: do celular (escolhido acima).';
    const tip = m.type === 'interno' ? ' Para usar a lapela, conecte o receptor USB‑C.'
      : m.type === 'bluetooth' ? ' Atenção: Bluetooth direto grava com qualidade de ligação.' : '';
    return `Microfone: ${MIC_KIND[m.type] || m.type}${name}${rate}.${tip}`;
  }

  /** Arquivo nativo que está na tela (formato × voz). */
  function curNative() {
    if (!recNative) return null;
    if (recSel === 'v') return recNative.v;
    return recVoice === 't' && recNative.t ? recNative.t : recNative.h;
  }

  function nativeDetails(r) {
    const enc = r.encoder ? ` · ${r.encoder}${r.encoderHardware === false ? ' (software)' : r.encoderHardware ? ' (hardware)' : ''}` : '';
    const m = recNative?.h.mic;
    const mic = m?.type ? ` · mic ${MIC_KIND[m.type] || m.type}${m.rate ? ` ${Math.round(m.rate / 100) / 10} kHz` : ''}` : '';
    const isT = r === recNative?.t || (r === recNative?.v && r.voice && r.voice !== 'off');
    const voz = r.audioRate ? ` · voz ${isT ? `tratada (${recNative.voice})` : 'original'}` : ' · sem áudio';
    // Motivo da última falha fica à vista (print = diagnóstico).
    const fail = [recNative?.tFail && `voz: ${recNative.tFail}`, recNative?.vFail && `vertical: ${recNative.vFail}`].filter(Boolean);
    return `${r.width || '?'}×${r.height || '?'} · ${r.fpsReal ?? '?'} fps${enc}${mic}${voz}${fail.length ? ` · falhou — ${fail.join(' ')}` : ''}`;
  }

  function voiceTabs(k) {
    $('rec-voice-t').classList.toggle('on', k === 't');
    $('rec-voice-o').classList.toggle('on', k === 'o');
  }

  /** Voz tratada × original (horizontal). Mantém o ponto do vídeo para comparar. */
  function showVoice(k) {
    if (k === 't' && recNative?.tFail && !recNative.t) { retryNative('t'); return; }
    if (!recNative || (k === 't' && !recNative.t)) return;
    recVoice = k;
    voiceTabs(k);
    if (recSel === 'h') showFormat('h', { keepTime: true });
  }

  async function toggleRecording() {
    if (diagRunning) return;
    if (isRecording()) {
      stopRecording();
      pause();
      return;
    }
    if (!capture.active()) return;
    $('av').hidden = true;
    await capture.resumeAudio();
    // Grava a partir do fim da contagem regressiva.
    if (pos > 0 || getSettings().countdown <= 0) { startRecording(); play(); return; }
    play();
    const wait = setInterval(() => {
      if (countdownTimer) return;
      clearInterval(wait);
      if (playing) startRecording();
    }, 50);
  }

  function showRecording() {
    renderCamBtn(); // navegador: gravação encerrada, pode trocar de novo
    const type = recorder.mimeType || recChunks[0]?.type || 'video/webm';
    recBlobs = { h: new Blob(recChunks, { type }) };
    recChunks = [];
    recorder = null;
    const path = recVertical?.end();
    recInfo = path && { points: path.length, first: Math.round(path[0]?.t ?? 0), last: Math.round(path.at(-1)?.t ?? 0) };
    recVertical = null;
    const dual = !!path;
    $('rec-formats').hidden = !dual;
    showFormat('h');
    const file = recFile();
    $('btn-rec-share').hidden = !(navigator.canShare && navigator.canShare({ files: [file] }));
    $('rec-result').hidden = false;
    renderCamBtn();
    if (dual) makeVertical(path, type);
    // Algo pedido durante a gravação (ex.: trocar microfone) fica para agora.
    else if (cameraMode && capture.needsRestart()) restartCamera();
  }

  /** Gera o vertical (9:16) a partir do horizontal + caminho do recorte. */
  async function makeVertical(path, type) {
    const tab = $('rec-tab-v');
    const label = $('rec-v-label');
    tab.disabled = true;
    label.textContent = 'Gerando 0%';
    const ctrl = new AbortController();
    renderAbort = ctrl;
    // Libera o aparelho: o preview ao vivo e a detecção param enquanto o vertical é gerado.
    capture.pauseReframe(true);
    try {
      const blob = await renderVertical(recBlobs.h, path, {
        fps: recFps,
        mimeType: pickMime('video') || type,
        signal: ctrl.signal,
        onProgress: (f) => { label.textContent = `Gerando ${Math.floor(f * 100)}%`; },
      });
      if (!blob || ctrl.signal.aborted) return;
      recBlobs.v = blob;
      label.textContent = 'Vertical';
      tab.disabled = false;
      toast('Vídeo vertical pronto.');
    } catch {
      if (!ctrl.signal.aborted) { label.textContent = 'Vertical (falhou)'; toast('Não foi possível gerar o vertical.'); }
    } finally {
      if (renderAbort === ctrl) renderAbort = null;
      capture.pauseReframe(false);
      if (!ctrl.signal.aborted && cameraMode && capture.needsRestart()) restartCamera();
    }
  }

  function showFormat(f, { keepTime = false } = {}) {
    if (recNative) {
      if (f === 'v' && recNative.vFail && !recNative.v) { retryNative('v'); return; }
      if (!recNative[f]) return;
      recSel = f;
      const cur = curNative();
      const preview = $('rec-preview');
      const t = keepTime ? preview.currentTime : 0;
      const wasPlaying = keepTime && !preview.paused;
      preview.pause();
      preview.src = fileUrl(cur.path);
      if (t > 0) {
        preview.addEventListener('loadedmetadata', () => {
          preview.currentTime = t;
          if (wasPlaying) preview.play().catch(() => {});
        }, { once: true });
      }
      $('rec-details').textContent = nativeDetails(cur);
      $('rec-tab-h').classList.toggle('on', f === 'h');
      $('rec-tab-v').classList.toggle('on', f === 'v');
      // A escolha de voz vale para o horizontal; o vertical já sai com a voz tratada.
      $('rec-voice').hidden = recNative.voice === 'off' || f === 'v';
      return;
    }
    if (!recBlobs[f]) return;
    recSel = f;
    const preview = $('rec-preview');
    preview.pause();
    if (preview.src) URL.revokeObjectURL(preview.src);
    preview.src = URL.createObjectURL(recBlobs[f]);
    $('rec-tab-h').classList.toggle('on', f === 'h');
    $('rec-tab-v').classList.toggle('on', f === 'v');
  }

  function recFile() {
    const blob = recBlobs[recSel];
    const ext = blob.type.includes('mp4') ? 'mp4' : 'webm';
    const d = new Date();
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
    const suffix = $('rec-formats').hidden ? '' : recSel === 'v' ? '-vertical' : '-horizontal';
    return new File([blob], `teleprompter-${stamp}${suffix}.${ext}`, { type: blob.type });
  }

  function closeRecording() {
    renderAbort?.abort();
    renderAbort = null;
    const preview = $('rec-preview');
    preview.pause();
    if (recNative) {
      // Compartilhado: o outro app pode ainda estar lendo; o arquivo some no próximo início do app.
      if (!recNativeShared) {
        for (const r of [recNative.h, recNative.t, recNative.v]) if (r) NativeCam.deleteFile({ path: r.path }).catch(() => {});
      }
      recNative = null;
      clearPending(); // descartou ou terminou de salvar: nada mais esperando
      $('rec-details').hidden = true;
      $('rec-voice').hidden = true;
    } else if (preview.src) URL.revokeObjectURL(preview.src);
    preview.removeAttribute('src');
    preview.load(); // descarrega a mídia; sem isso o áudio segue tocando em segundo plano
    recBlobs = {};
    recSel = 'h';
    $('rec-result').hidden = true;
    renderCamBtn();
  }

  // Com dois formatos, salvar/compartilhar um não fecha a tela (falta o outro).
  const dualPending = () => !$('rec-formats').hidden;

  /** Nome válido no Windows/Android, sem a extensão (o app sempre põe a certa). */
  function cleanName(raw, ext) {
    return String(raw || '')
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
      .replace(new RegExp(`\\.(${ext}|mp4|webm|mov|m4a)$`, 'i'), '')
      .replace(/\s+/g, ' ').trim().replace(/^[.\s]+|[.\s]+$/g, '')
      .slice(0, 100);
  }

  /** Pergunta o nome antes de salvar (vem o título do roteiro). null = cancelou. */
  async function askFileName(ext) {
    const d = new Date();
    const p2 = (n) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
    const suffix = dualPending() ? (recSel === 'v' ? ' vertical' : ' horizontal') : '';
    const fallback = `teleprompter-${stamp}`;
    const typed = await ask({
      title: 'Nome do vídeo', ok: 'Salvar', icon: 'download', danger: false,
      input: { value: (cleanName(curTitle, ext) || fallback) + suffix, suffix: '.' + ext },
    });
    if (typed === null) return null;
    return (cleanName(typed, ext) || fallback + suffix.replace(' ', '-')) + '.' + ext;
  }

  async function saveRecording() {
    if (recNative) {
      const name = await askFileName('mp4');
      if (!name || !recNative) return;
      try {
        const dir = getSettings().saveDir;
        const r = await NativeCam.saveToGallery({ path: curNative().path, name, ...(dir?.uri && { folder: dir.uri }) });
        const where = r?.custom ? `na pasta ${r.folder}` : 'na galeria (Movies/Teleprompter)';
        const what = dualPending() ? (recSel === 'v' ? 'Vertical' : 'Horizontal') : 'Vídeo';
        if (r?.folderFailed) toast(`Sem acesso à pasta ${dir.name}: ${what.toLowerCase()} salvo na galeria (Movies/Teleprompter). Escolha a pasta de novo nas configurações.`, { sticky: true });
        else toast(`${what} salvo ${where}.`);
        if (!dualPending()) closeRecording();
      } catch (e) {
        toast('Não foi possível salvar: ' + (e?.message || e));
      }
      return;
    }
    const file = recFile();
    const name = await askFileName(file.name.split('.').pop());
    if (!name) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    if (dualPending()) {
      toast(`${recSel === 'v' ? 'Vertical' : 'Horizontal'} salvo em Downloads.`);
    } else {
      toast('Vídeo salvo em Downloads.');
      closeRecording();
    }
  }

  async function shareRecording() {
    if (recNative) {
      recNativeShared = true;
      // Compartilhou (formato único): já houve ação — não reabre a tela se o app fechar.
      if (!dualPending()) { recNative.acted = true; clearPending(); }
      NativeCam.shareFile({ path: curNative().path }).catch((e) => toast('Não foi possível compartilhar: ' + (e?.message || e)));
      return;
    }
    try {
      await navigator.share({ files: [recFile()], title: 'Teleprompter' });
      if (!dualPending()) closeRecording();
    } catch { /* cancelado */ }
  }

  // ---------- Ciclo de vida ----------
  async function open(script, { camera = false } = {}) {
    active = true;
    curScriptId = script.id || null;
    curTitle = script.title || '';
    cameraMode = camera;
    view.classList.toggle('camera', camera);
    btnRec.hidden = !camera;
    btnRec.innerHTML = icon('video');
    btnToggle.hidden = camera; // modo câmera: sem play de teste, só gravar / pausar / parar
    text.textContent = script.text || '';
    pos = 0;
    maxPos = 0;
    sheets.forEach((id) => { $(id).hidden = true; });
    closeRecording();
    if (isNative) restorePending(); // gravação que ficou sem ação volta na tela
    lockScreen();
    applySettings();
    renderState();
    if (camera && !(await startCamera())) {
      btnRec.hidden = true;
      btnToggle.hidden = false;
      cameraMode = false;
      view.classList.remove('camera');
      layout();
    }
  }

  function close() {
    if (!active) return;
    if (nativeRec) {
      // Saiu gravando: descarta (nativeFinished apaga o arquivo porque active = false).
      resetRecUi();
      capture.recStop().then(nativeFinished).catch(() => {});
    } else if (isRecording()) {
      recorder.onstop = null;
      stopRecording();
      recVertical?.end();
      recVertical = null;
      recorder = null;
    }
    pause();
    cancelCountdown();
    stopTestAudio();
    stopCamera();
    // Saiu com o vídeo na tela: não apaga — fica esperando (volta ao abrir de novo).
    if (recNative) hideRecording(); else closeRecording();
    wakeLock?.release().catch(() => {});
    wakeLock = null;
    if (isNative) NativeCam.keepAwake({ on: false }).catch(() => {});
    active = false;
    cameraMode = false;
  }

  return {
    open, close, applySettings, toggle, changeSpeed,
    restart: () => { pause(); cancelCountdown(); setPos(0); },
    toggleRecording, toggleRecPause, switchCam, saveRecording, shareRecording, discardRecording: closeRecording, showFormat, showVoice,
    isRecording,
    isCamera: () => cameraMode,
    pendingScriptId: () => (isNative ? readPending()?.scriptId ?? null : null),
    hasPending: () => isNative && !!readPending()?.h?.path,
    openAv: () => { $('settings').hidden = true; $('av').hidden = false; renderAv(); },
    closeAv: () => { $('av').hidden = true; stopTestAudio(); },
    testMic,
    renderSaveDir,
    playTest,
    runDiag,
    copyDiag,
    debug: () => ({ reframe: capture.reframeState(), size: capture.videoSize(), vertical: capture.isVertical(), level: capture.level(), rendering: !!renderAbort, formats: Object.keys(recBlobs), recInfo }),
  };
}
