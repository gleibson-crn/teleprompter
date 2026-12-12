// Roteamento por hash + telas de lista e editor + ajustes + service worker.
import { icon } from './icons.js';
import * as store from './store.js';
import { createPrompter } from './prompter.js';
import { isNative, NativeCam } from './native.js';

const $ = (id) => document.getElementById(id);

// Ícones dos botões por ação (e spans com data-icon)
const ACTION_ICONS = {
  import: 'upload', export: 'download', new: 'plus', back: 'arrow-left', paste: 'clipboard-paste',
  delete: 'trash-2', close: 'x', restart: 'rotate-ccw', slower: 'minus', faster: 'plus',
  toggle: 'play', settings: 'settings', 'settings-close': 'x', record: 'video',
  av: 'sliders-horizontal', 'av-close': 'x', 'rec-switch-cam': 'switch-camera',
};
for (const btn of document.querySelectorAll('[data-action]')) {
  const name = ACTION_ICONS[btn.dataset.action];
  if (name && !btn.querySelector('[data-icon]')) btn.innerHTML = icon(name);
}
for (const el of document.querySelectorAll('[data-icon]')) el.innerHTML = icon(el.dataset.icon);

// ---------- Toast ----------
let toastTimer = 0;
function toast(msg, { onClick, sticky = false } = {}) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  el.classList.toggle('clickable', !!onClick);
  el.onclick = onClick || null;
  clearTimeout(toastTimer);
  if (!sticky) toastTimer = setTimeout(() => { el.hidden = true; }, 3500);
}

// ---------- Confirmação (diálogo do app, no lugar do confirm() do navegador) ----------
// Esc, "voltar" do Android e toque fora do cartão = Cancelar.
const askDialog = $('ask');
askDialog.addEventListener('click', (e) => { if (e.target === askDialog) askDialog.close(); });
// Com `input` ({ value, suffix }): pede um texto e devolve o digitado (ou null se cancelou).
$('ask-input').addEventListener('keydown', (e) => {
  // Enter confirma (sem isto o form usaria o 1º botão, que é Cancelar).
  if (e.key === 'Enter') { e.preventDefault(); askDialog.close('ok'); }
});
function ask({ title, message = '', ok, icon: ico = 'trash-2', danger = true, input = null }) {
  $('ask-title').textContent = title;
  $('ask-field').hidden = !input;
  if (input) {
    $('ask-input').value = input.value || '';
    $('ask-suffix').textContent = input.suffix || '';
  }
  $('ask-msg').textContent = message;
  $('ask-ico').innerHTML = icon(ico);
  $('ask-ok').textContent = ok;
  $('ask-ok').className = danger ? 'btn danger' : 'btn primary';
  askDialog.classList.toggle('safe', !danger);
  askDialog.returnValue = '';
  askDialog.showModal();
  if (input) { const el = $('ask-input'); el.focus(); el.select(); }
  return new Promise((resolve) => {
    askDialog.addEventListener('close', () => {
      const yes = askDialog.returnValue === 'ok';
      resolve(input ? (yes ? $('ask-input').value : null) : yes);
    }, { once: true });
  });
}
const askStopRecording = () => ask({
  title: 'Parar a gravação e sair?', message: 'O vídeo que está sendo gravado será perdido.', ok: 'Parar e sair', icon: 'square',
});

// ---------- Ajustes ----------
let settings = store.loadSettings();
const getSettings = () => settings;
function setSetting(key, value) {
  settings = { ...settings, [key]: value };
  store.saveSettings(settings);
  syncSettingsForm();
  prompter.applySettings();
}

const FORMAT = {
  speed: (v) => v,
  fontSize: (v) => v + ' px',
  margin: (v) => v + '%',
  guidePos: (v) => v + '%',
  countdown: (v) => (v ? v + ' s' : 'desligada'),
  gainDb: (v) => (v ? '+' + v + ' dB' : '0 dB'),
};
function syncSettingsForm() {
  for (const input of document.querySelectorAll('[data-setting]')) {
    const key = input.dataset.setting;
    if (input.type === 'checkbox') input.checked = !!settings[key];
    else input.value = settings[key];
    const out = document.querySelector(`[data-out="${key}"]`);
    if (out) out.textContent = FORMAT[key](settings[key]);
  }
}
for (const input of document.querySelectorAll('[data-setting]')) {
  input.addEventListener('input', () => {
    const v = input.type === 'checkbox' ? input.checked
      : input.tagName === 'SELECT' && !('number' in input.dataset) ? input.value
      : Number(input.value);
    setSetting(input.dataset.setting, v);
  });
}

const prompter = createPrompter({ getSettings, setSetting, toast, ask });
// Leitura de estado para diagnóstico/testes automatizados (somente leitura).
globalThis.__teleprompter = { debug: prompter.debug };

// ---------- Navegação ----------
// history.state.d = profundidade dentro do app, para o "voltar" não sair do PWA.
function go(hash) {
  history.pushState({ d: (history.state?.d || 0) + 1 }, '', hash);
  render();
}
function back(fallback = '#/') {
  if (history.state?.d > 0) history.back();
  else { history.replaceState({ d: 0 }, '', fallback); render(); }
}
let lastHash = location.hash;
let leaving = false; // saída já confirmada: o próximo popstate não pergunta de novo
async function leavePrompter() {
  if (prompter.isRecording() && !(await askStopRecording())) return;
  leaving = true;
  back(`#/edit/${currentId}`);
}
window.addEventListener('popstate', () => {
  // "Voltar" do Android durante a gravação: fica na tela e confirma antes de perder o vídeo.
  if (!leaving && prompter.isRecording()) {
    history.pushState({ d: (history.state?.d || 0) + 1 }, '', lastHash);
    leavePrompter();
    return;
  }
  leaving = false;
  render();
});

const VIEWS = ['view-list', 'view-edit', 'view-prompter'];
function show(id) {
  for (const v of VIEWS) $(v).hidden = v !== id;
}

let currentId = null;

function render() {
  lastHash = location.hash;
  const [, route, id] = (location.hash || '#/').split('/');
  if (route !== 'play' && route !== 'cam') prompter.close();
  const script = id ? store.getScript(id) : null;

  if ((route === 'edit' || route === 'play' || route === 'cam') && !script) {
    history.replaceState({ d: 0 }, '', '#/');
    return render();
  }
  currentId = script?.id || null;

  if (route === 'edit') {
    $('edit-title').value = script.title;
    $('edit-text').value = script.text;
    textTouched = false;
    updateStats();
    show('view-edit');
  } else if (route === 'play' || route === 'cam') {
    show('view-prompter');
    prompter.open(script, { camera: route === 'cam' });
  } else {
    renderList();
    show('view-list');
  }
}

// ---------- Lista ----------
function renderList() {
  const items = store.listScripts();
  const ul = $('script-list');
  ul.replaceChildren(...items.map((s) => {
    const li = document.createElement('li');
    li.className = 'script-item';
    const h = document.createElement('h3');
    h.textContent = s.title || 'Sem título';
    const p = document.createElement('p');
    p.textContent = s.text.trim() || 'Vazio';
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = `${stats(s.text)} · editado ${new Date(s.updated).toLocaleDateString('pt-BR')}`;
    li.append(h, p, meta);
    li.onclick = () => go(`#/edit/${s.id}`);
    return li;
  }));
  $('empty-list').hidden = items.length > 0;
}

// ---------- Editor ----------
function stats(text) {
  const words = (text.match(/\S+/g) || []).length;
  const secs = Math.round(words / 2.5); // ~150 palavras/min
  return `${words} palavra${words === 1 ? '' : 's'} · ~${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
}
function updateStats() {
  $('edit-stats').textContent = stats($('edit-text').value);
}

let saveTimer = 0;
function scheduleSave() {
  const id = currentId;
  const patch = { title: $('edit-title').value, text: $('edit-text').value };
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => store.updateScript(id, patch), 300);
}
function flushSave() {
  if (!saveTimer || !currentId) return;
  clearTimeout(saveTimer);
  saveTimer = 0;
  store.updateScript(currentId, { title: $('edit-title').value, text: $('edit-text').value });
}
$('edit-title').addEventListener('input', scheduleSave);
$('edit-text').addEventListener('input', () => { updateStats(); scheduleSave(); });
// O usuário já posicionou o cursor no texto? (senão o Colar vai para o fim)
let textTouched = false;
$('edit-text').addEventListener('focus', () => { textTouched = true; });
window.addEventListener('pagehide', flushSave);

// ---------- Importar / exportar ----------
function download(name, content, type) {
  if (isNative) {
    // A WebView do APK não baixa por <a download>: grava direto em Downloads.
    NativeCam.saveText({ name, text: content, mime: type })
      .then(() => toast(`Salvo em Downloads: ${name}`))
      .catch((e) => toast('Não foi possível salvar: ' + (e?.message || e)));
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

$('import-input').addEventListener('change', async (e) => {
  let n = 0;
  for (const file of e.target.files) {
    const raw = await file.text();
    try {
      if (file.name.toLowerCase().endsWith('.json')) n += store.importJson(raw);
      else { store.createScript(file.name.replace(/\.[^.]+$/, ''), raw); n++; }
    } catch {
      toast(`Não consegui ler ${file.name}.`);
    }
  }
  e.target.value = '';
  if (n) toast(`${n} roteiro${n === 1 ? '' : 's'} importado${n === 1 ? '' : 's'}.`);
  renderList();
});

// ---------- Ações ----------
const ACTIONS = {
  new: () => { const s = store.createScript(); go(`#/edit/${s.id}`); setTimeout(() => $('edit-text').focus(), 50); },
  import: () => $('import-input').click(),
  export: () => download(`teleprompter-roteiros-${new Date().toISOString().slice(0, 10)}.json`, store.exportScripts(), 'application/json'),
  back: () => { flushSave(); back('#/'); },
  // Cola a área de transferência no texto: no cursor, ou no fim se ainda não tocou no texto.
  paste: async () => {
    const ta = $('edit-text');
    let clip = '';
    try {
      clip = isNative ? (await NativeCam.readClipboard()).text : await navigator.clipboard.readText();
    } catch {
      toast('Sem acesso à área de transferência. Toque e segure no texto e escolha Colar.');
      return;
    }
    if (!clip) { toast('A área de transferência está vazia.'); return; }
    if (!textTouched) {
      if (ta.value && !ta.value.endsWith('\n')) clip = '\n' + clip;
      ta.setSelectionRange(ta.value.length, ta.value.length);
    }
    ta.focus();
    ta.setRangeText(clip, ta.selectionStart, ta.selectionEnd, 'end');
    ta.dispatchEvent(new Event('input'));
    toast('Texto colado.');
  },
  delete: async () => {
    if (!(await ask({ title: 'Excluir este roteiro?', message: 'Não dá para desfazer.', ok: 'Excluir' }))) return;
    clearTimeout(saveTimer);
    saveTimer = 0;
    store.deleteScript(currentId);
    back('#/');
  },
  play: () => { flushSave(); go(`#/play/${currentId}`); },
  camera: () => { flushSave(); go(`#/cam/${currentId}`); },
  close: () => leavePrompter(),
  toggle: () => prompter.toggle(),
  update: () => offerUpdate(),
  restart: () => prompter.restart(),
  slower: () => prompter.changeSpeed(-1),
  faster: () => prompter.changeSpeed(1),
  record: () => prompter.toggleRecording(),
  'rec-pause': () => prompter.toggleRecPause(),
  'rec-switch-cam': () => prompter.switchCam(),
  settings: () => { prompter.closeAv(); syncSettingsForm(); $('settings').hidden = false; },
  'settings-close': () => { $('settings').hidden = true; },
  av: () => { syncSettingsForm(); prompter.openAv(); },
  'av-close': () => prompter.closeAv(),
  'mic-test': () => prompter.testMic(),
  'pick-folder': async () => {
    try {
      const r = await NativeCam.pickFolder();
      if (r?.cancelled) return;
      setSetting('saveDir', { uri: r.uri, name: r.name });
      prompter.renderSaveDir();
      toast(`Os vídeos vão ser salvos em ${r.name}.`);
    } catch (e) {
      toast(e?.message || 'Não foi possível escolher a pasta.');
    }
  },
  'folder-default': () => {
    setSetting('saveDir', null);
    prompter.renderSaveDir();
    toast('Os vídeos voltam a ser salvos na galeria (Movies/Teleprompter).');
  },
  diag: () => prompter.runDiag(),
  'diag-copy': () => prompter.copyDiag(),
  'mic-play-raw': () => prompter.playTest('raw'),
  'mic-play-processed': () => prompter.playTest('processed'),
  'rec-save': () => prompter.saveRecording(),
  'rec-share': () => prompter.shareRecording(),
  'rec-show-h': () => prompter.showFormat('h'),
  'rec-show-v': () => prompter.showFormat('v'),
  'rec-voice-t': () => prompter.showVoice('t'),
  'rec-voice-o': () => prompter.showVoice('o'),
  'rec-discard': async () => {
    if (await ask({ title: 'Descartar esta gravação?', message: 'O vídeo será apagado e não dá para recuperar.', ok: 'Descartar' })) prompter.discardRecording();
  },
};
document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-action]');
  if (btn) ACTIONS[btn.dataset.action]?.();
});

// ---------- APK: aviso de nova versão (Releases do GitHub) ----------
// App fora da loja não se instala sozinho: o app baixa o APK e abre o instalador (1 toque).
const RELEASES_API = 'https://api.github.com/repos/gleibson-crn/teleprompter/releases/latest';
const parseVer = (v) => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v || '')?.slice(1).map(Number) || null;
const newer = (a, b) => { for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]; return false; };
let pendingUpdate = null; // URL do APK enquanto o usuário libera "instalar apps desconhecidos"

async function installUpdate(url) {
  toast('Baixando a atualização…');
  try {
    await NativeCam.installUpdate({ url });
    pendingUpdate = null;
  } catch (e) {
    pendingUpdate = e?.code === 'PERMISSION' ? url : null;
    toast(e?.message || String(e), { sticky: e?.code === 'PERMISSION' });
  }
}

// Versão nova encontrada: { tag, url, cur }. Enquanto existir, o botão Atualizar fica no topo da lista
// (o modal aparece 1 vez por versão; se fechar sem querer, o botão continua lá).
let available = null;
let lastCheck = 0;

async function offerUpdate() {
  if (!available) return;
  const ok = await ask({
    title: 'Nova versão disponível',
    message: `A versão ${available.tag} está pronta (você tem ${available.cur}). Baixar e instalar agora? Os roteiros continuam.`,
    ok: 'Atualizar', icon: 'download', danger: false,
  });
  if (ok) installUpdate(available.url);
  else toast('Quando quiser, toque em Atualizar no topo da lista.');
}

async function checkUpdate() {
  lastCheck = Date.now();
  try {
    const { name } = await NativeCam.appVersion();
    const cur = parseVer(name);
    if (!cur) return; // build de teste (ex.: 1.0.12-main): não oferece atualização
    const r = await fetch(RELEASES_API, { headers: { Accept: 'application/vnd.github+json' } });
    if (!r.ok) return;
    const rel = await r.json();
    const next = parseVer(rel.tag_name);
    const apk = rel.assets?.find((a) => a.name.endsWith('.apk'));
    if (!next || !apk || !newer(next, cur)) return;
    const first = available?.tag !== rel.tag_name;
    available = { tag: rel.tag_name, url: apk.browser_download_url, cur: name };
    $('btn-update').hidden = false;
    if (first) offerUpdate();
  } catch { /* sem internet: tenta na próxima abertura */ }
}

// ---------- Versão no topo ----------
// APK: versionName = tag do release (v1.0.18; build de teste = 1.0.N-main). PWA: versão do cache do service worker.
async function showVersion() {
  let v = '';
  try {
    if (isNative) v = (await NativeCam.appVersion()).name || '';
    else if (window.caches) {
      const n = (await caches.keys()).map((k) => /^teleprompter-v(\d+)$/.exec(k)?.[1]).filter(Boolean).map(Number);
      if (n.length) v = `web v${Math.max(...n)}`;
    }
  } catch { /* sem versão: não mostra */ }
  if (!v) return;
  $('app-ver').textContent = /^\d/.test(v) ? 'v' + v : v;
  $('app-ver').hidden = false;
}
showVersion();
// PWA: o cache nasce depois da 1ª instalação do service worker.
if (!isNative) navigator.serviceWorker?.ready.then(() => setTimeout(showVersion, 1500)).catch(() => {});

if (isNative) {
  checkUpdate();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    // Voltou dos ajustes depois de liberar a instalação: continua de onde parou.
    if (pendingUpdate) installUpdate(pendingUpdate);
    // App ficou aberto em segundo plano: procura de novo (no máx. a cada 30 min).
    else if (Date.now() - lastCheck > 30 * 60_000) checkUpdate();
  });
}

// ---------- Service worker (offline + aviso de nova versão) ----------
// No APK os arquivos vêm dentro do app (atualiza instalando o APK novo): sem service worker.
if (!isNative && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').then((reg) => {
    reg.addEventListener('updatefound', () => {
      const sw = reg.installing;
      sw?.addEventListener('statechange', () => {
        if (sw.state === 'installed' && navigator.serviceWorker.controller) {
          toast('Nova versão disponível — toque para atualizar.', {
            sticky: true,
            onClick: () => { updating = true; sw.postMessage('skipWaiting'); },
          });
        }
      });
    });
  }).catch(() => {});
  // Só recarrega quando o usuário pediu a atualização (a 1ª instalação também troca o controller).
  let updating = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!updating) return;
    updating = false;
    location.reload();
  });
}

if (!history.state) history.replaceState({ d: 0 }, '', location.hash || '#/');
render();

// APK: gravação que ficou sem ação (app fechado com o vídeo na tela) — reabre direto nela.
// Sem pendência, limpa gravações antigas que sobraram (ex.: compartilhadas em outra sessão).
if (isNative) {
  if (prompter.hasPending()) {
    const id = prompter.pendingScriptId();
    const script = (id && store.getScript(id)) || store.listScripts()[0];
    if (script && !/^#\/(play|cam)\//.test(location.hash || '')) go(`#/play/${script.id}`);
  } else {
    NativeCam.cleanupRecordings({ keep: [] }).catch(() => {});
  }
}
