// Страница MalmDrop Open (open.html#ТОКЕН): общий обмен без регистрации.
// Всё общение — через Edge Function open-drop; файлы грузятся напрямую в Storage по подписанной ссылке.
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';
import { esc, fmtSize, timeAgo, toast, deviceName, confirmSheet } from './ui.js';
import { icon } from './icons.js';

const API = `${SUPABASE_URL}/functions/v1/open-drop`;
const token = location.hash.slice(1);
const view = document.getElementById('view');
const sender = (() => {
  try { return localStorage.getItem('malm.open.name') || deviceName(); } catch { return deviceName(); }
})();

async function call(action, extra = {}) {
  const res = await fetch(API, {
    method: 'POST',
    headers: { 'content-type': 'application/json', apikey: SUPABASE_ANON_KEY },
    body: JSON.stringify({ token, action, sender, ...extra }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) throw new Error(data.error || `Ошибка ${res.status}`);
  return data;
}

// Загрузка с прогрессом (XHR умеет показывать прогресс, fetch — нет)
function put(url, file, onProgress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('PUT', url);
    x.setRequestHeader('content-type', file.type || 'application/octet-stream');
    x.setRequestHeader('x-upsert', 'false');
    x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded);
    x.onload = () => (x.status < 300 ? resolve() : reject(new Error(`Загрузка не удалась (${x.status})`)));
    x.onerror = () => reject(new Error('Сеть недоступна'));
    x.send(file);
  });
}

function fatal(msg) {
  view.innerHTML = `<div class="card open-empty">${icon('link')}<h2>Ссылка не работает</h2><p class="muted">${esc(msg)}</p></div>`;
}

if (!token) fatal('В ссылке нет кода комнаты. Попроси владельца прислать ссылку ещё раз.');
else start();

function start() {
  view.innerHTML = `
    <p class="muted open-intro">Закинь сюда файлы или текст — их увидят все, у кого есть эта ссылка.
      Регистрация не нужна. Всё удаляется само через 3 дня.</p>
    <div class="card">
      <form id="f" class="stack">
        <textarea name="body" rows="3" placeholder="Текст или ссылка…"></textarea>
        <label class="drop-zone" id="zone">
          <input type="file" name="files" multiple hidden>
          <span id="zone-label"></span>
        </label>
        <div class="picked" id="picked"></div>
        <div class="progress" id="prog" hidden><div></div></div>
        <button type="submit" id="send">${icon('share')} Отправить</button>
      </form>
      <p class="muted small" id="usage"></p>
    </div>
    <div id="list"><div class="card"><p class="muted">Загрузка…</p></div></div>
    <p class="muted small open-foot">MalmDrop Open · личный обменник. Не загружай сюда пароли и документы, которые нельзя показывать другим.</p>`;

  const form = view.querySelector('#f');
  const list = view.querySelector('#list');
  const zone = view.querySelector('#zone');
  const prog = view.querySelector('#prog');
  const sendBtn = view.querySelector('#send');
  let maxFile = 200 * 1024 * 1024;
  let picked = [];
  let items = [];

  const showPicked = () => {
    view.querySelector('#zone-label').innerHTML = `${icon('plus')} ${picked.length ? 'Добавить ещё' : `Выбрать файлы или перетащить сюда (до ${maxFile / 1048576} МБ)`}`;
    view.querySelector('#picked').innerHTML = picked.map((f, i) => `
      <span class="pick-item"><span class="pick-name">${esc(f.name)}</span><span class="muted small">${fmtSize(f.size)}</span>
        <button type="button" class="icon-btn" data-unpick="${i}" aria-label="Убрать">${icon('x')}</button></span>`).join('');
  };
  const addFiles = (files) => {
    for (const f of files) if (!picked.some((p) => p.name === f.name && p.size === f.size)) picked.push(f);
    showPicked();
  };
  showPicked();
  form.files.addEventListener('change', () => { addFiles([...form.files.files]); form.files.value = ''; });
  view.querySelector('#picked').addEventListener('click', (e) => {
    const b = e.target.closest('[data-unpick]');
    if (b) { picked.splice(+b.dataset.unpick, 1); showPicked(); }
  });
  zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('over'));
  zone.addEventListener('drop', (e) => { e.preventDefault(); zone.classList.remove('over'); addFiles([...e.dataTransfer.files]); });
  document.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files || [])];
    if (files.length && !e.clipboardData.getData('text')) { e.preventDefault(); addFiles(files); }
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = form.body.value.trim();
    const files = [...picked];
    if (!body && !files.length) return toast('Добавь текст или файл');
    sendBtn.disabled = true;
    const failed = [];
    try {
      if (body) { await call('text', { body }); form.body.value = ''; }
      const total = files.reduce((s, f) => s + f.size, 0) || 1;
      let sent = 0;
      for (const [n, f] of files.entries()) {
        try {
          if (f.size > maxFile) throw new Error(`больше ${maxFile / 1048576} МБ`);
          sendBtn.textContent = `${files.length > 1 ? `${n + 1}/${files.length} · ` : ''}${f.name}`;
          prog.hidden = false;
          const { path, urls, chunk } = await call('upload', { name: f.name, size: f.size, mime: f.type });
          // Большие файлы — частями (сервер выдал по ссылке на каждую часть)
          for (const [i, url] of urls.entries()) {
            const part = urls.length > 1 ? f.slice(i * chunk, Math.min(f.size, (i + 1) * chunk)) : f;
            const base = sent + i * chunk;
            if (urls.length > 1) sendBtn.textContent = `${files.length > 1 ? `${n + 1}/${files.length} · ` : ''}часть ${i + 1}/${urls.length} · ${f.name}`;
            await put(url, part, (loaded) => { prog.firstElementChild.style.width = `${Math.round(((base + loaded) / total) * 100)}%`; });
          }
          await call('commit', { path, name: f.name, size: f.size, mime: f.type });
          sent += f.size;
          picked = picked.filter((p) => p !== f);
        } catch (err) {
          failed.push(`${f.name}: ${err.message || err}`);
        }
      }
      showPicked();
      toast(failed.length ? `Не отправлено: ${failed.join('; ')}` : 'Отправлено', failed.length ? 6000 : 2200);
      await load();
    } catch (err) {
      toast(err.message || String(err), 5000);
    } finally {
      prog.hidden = true;
      sendBtn.disabled = false;
      sendBtn.innerHTML = `${icon('share')} Отправить`;
    }
  });

  const dlUrl = (it) => `${it.url}&download=${encodeURIComponent(it.name || 'file')}`;
  function draw() {
    list.innerHTML = items.length ? items.map((it) => {
      const isImg = it.kind === 'file' && it.chunks <= 1 && /^image\//.test(it.mime || '') && it.url;
      const meta = `<div class="muted small">${esc(it.sender || 'гость')} · ${timeAgo(it.created_at)}</div>`;
      if (it.kind === 'text') {
        const linkified = esc(it.body).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>');
        return `<div class="card drop" data-id="${it.id}" draggable="true"><div class="drop-text">${linkified}</div>${meta}
          <div class="btn-row"><button class="secondary sm" data-copy>${icon('copy')} Копировать</button>
          <button class="secondary sm" data-del aria-label="Удалить">${icon('trash')}</button></div></div>`;
      }
      return `<div class="card drop" data-id="${it.id}" ${it.chunks <= 1 && it.url ? 'draggable="true"' : ''}>
        ${isImg ? `<a href="${esc(it.url)}" target="_blank" rel="noopener"><img class="drop-img" src="${esc(it.url)}" alt="" loading="lazy"></a>` : ''}
        <div class="drop-file">${icon(isImg ? 'image' : 'file')}<b>${esc(it.name)}</b><span class="muted small">${fmtSize(it.size)}</span></div>
        ${meta}
        <div class="btn-row">${it.chunks > 1 ? `<button class="sm" data-join>${icon('download')} Скачать</button>`
          : it.url ? `<a class="btn sm" href="${esc(dlUrl(it))}" download="${esc(it.name)}">${icon('download')} Скачать</a>` : ''}
          <button class="secondary sm" data-del aria-label="Удалить">${icon('trash')}</button></div></div>`;
    }).join('') : `<div class="card open-empty">${icon('swap')}<p class="muted">Пока пусто. Отправь первый файл или текст.</p></div>`;
  }

  let loading = false;
  async function load() {
    if (loading) return;
    loading = true;
    try {
      const data = await call('list');
      maxFile = data.max_file || maxFile;
      view.querySelector('#usage').textContent = `Занято ${fmtSize(data.used)} из ${fmtSize(data.limit)} · хранится ${data.keep_days} дня`;
      const sig = JSON.stringify(data.items.map((i) => i.id));
      if (sig !== draw.sig) { items = data.items; draw.sig = sig; draw(); }
      showPicked();
    } catch (e) {
      if (/не найдена|Неверная/.test(e.message)) fatal(e.message);
      else if (!items.length) list.innerHTML = `<div class="card"><p>${esc(e.message)}</p></div>`;
    } finally {
      loading = false;
    }
  }

  // ПК (Chrome/Edge): карточку файла можно перетащить в папку или другое приложение как настоящий файл
  list.addEventListener('dragstart', (e) => {
    const it = items.find((x) => x.id === e.target.closest('.drop')?.dataset.id);
    if (!it) return;
    if (it.kind === 'text') return e.dataTransfer.setData('text/plain', it.body);
    if (!it.url) return;
    e.dataTransfer.setData('DownloadURL', `${it.mime || 'application/octet-stream'}:${(it.name || 'file').replace(/:/g, '_')}:${it.url}`);
    e.dataTransfer.setData('text/uri-list', it.url);
  });

  list.addEventListener('click', async (e) => {
    const card = e.target.closest('.drop');
    const it = items.find((x) => x.id === card?.dataset.id);
    if (!it) return;
    const join = e.target.closest('[data-join]');
    if (join) {
      // Файл из частей: скачиваем все части и склеиваем в браузере
      join.disabled = true;
      try {
        const parts = [];
        for (const [i, u] of it.urls.entries()) {
          join.textContent = `Часть ${i + 1}/${it.urls.length}…`;
          const r = await fetch(u);
          if (!r.ok) throw new Error(`часть ${i + 1}: ${r.status}`);
          parts.push(await r.blob());
        }
        const blob = new Blob(parts, { type: it.mime || 'application/octet-stream' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = it.name || 'file';
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      } catch (err) {
        toast('Не удалось скачать: ' + (err.message || err));
      } finally {
        join.disabled = false;
        join.innerHTML = `${icon('download')} Скачать`;
      }
      return;
    }
    if (e.target.closest('[data-copy]')) {
      try { await navigator.clipboard.writeText(it.body); toast('Скопировано'); } catch { toast('Не удалось скопировать'); }
    } else if (e.target.closest('[data-del]')) {
      confirmSheet({
        title: 'Удалить?', text: 'Элемент исчезнет у всех, у кого есть ссылка.', ok: 'Удалить',
        onOk: async () => { try { await call('delete', { id: it.id }); await load(); } catch (err) { toast(err.message); } },
      });
    }
  });

  load();
  // Обновляем список, пока страница открыта
  setInterval(() => { if (!document.hidden) load(); }, 5000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
}
