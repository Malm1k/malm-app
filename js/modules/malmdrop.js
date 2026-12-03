// MalmDrop: передача текста и файлов между своими устройствами (iPhone, iPad, ПК).
// Данные: таблица public.drops + приватный бакет Storage «drops» (папка = id пользователя).
// Бесплатный Supabase: максимум 50 МБ на объект и 1 ГБ всего. Поэтому файлы > 45 МБ режутся на части
// (<path>.part0, .part1 ...), а при скачивании собираются обратно. Файлы старше KEEP_DAYS удаляются сами.
import { icon, dot } from '../icons.js';
import { getDb } from '../db.js';
import { getUser, renderLogin } from '../auth.js';
import { esc, deviceName, timeAgo, fmtSize, toast, confirmSheet } from '../ui.js';
import { openRoomSheet } from '../open-room.js';

const CHUNK = 45 * 1024 * 1024;
const MAX_FILE = 500 * 1024 * 1024;
const QUOTA = 1024 * 1024 * 1024;
const KEEP_DAYS = 7;
let channel = null;

const partPaths = (d) => (d.chunks > 1 ? Array.from({ length: d.chunks }, (_, i) => `${d.file_path}.part${i}`) : [d.file_path]);

export default {
  id: 'drop',
  title: 'MalmDrop',
  icon: icon('swap'),
  async render(el) {
    const user = await getUser();
    if (!user) return renderLogin(el, () => this.render(el), 'Войди, чтобы передавать файлы');
    const db = await getDb();

    el.innerHTML = `
      <div class="quick-row">
        <button type="button" class="quick" id="paste-send">${icon('clipboard')}<span>Вставить <br>из буфера</span></button>
        <button type="button" class="quick" id="copy-last">${icon('copy')}<span>Скопировать <br>последнее</span></button>
        <button type="button" class="quick" id="open-room">${icon('globe')}<span>MalmDrop <br>Open</span></button>
      </div>
      <div class="card">
        <form id="drop-form" class="stack">
          <textarea name="body" rows="3" placeholder="Текст или ссылка…"></textarea>
          <label class="drop-zone" id="zone">
            <input type="file" name="files" multiple hidden>
            <span id="zone-label"></span>
          </label>
          <div class="picked" id="picked"></div>
          <div class="progress" id="prog" hidden><div></div></div>
          <button type="submit">Отправить на все устройства</button>
        </form>
        <div class="usage-row">
          <p class="muted small" id="usage"></p>
          <button type="button" class="secondary sm danger" id="clear-all" hidden>Очистить всё</button>
        </div>
      </div>
      <div id="drops"></div>`;

    const form = el.querySelector('#drop-form');
    const list = el.querySelector('#drops');
    const zone = el.querySelector('#zone');
    const prog = el.querySelector('#prog');
    const fileInput = form.files;
    const defaultLabel = `Выбрать файлы или перетащить сюда (до ${MAX_FILE / 1048576} МБ)`;

    // Выбранные файлы копятся: можно выбирать несколько раз и перетаскивать пачками
    let picked = [];
    const showPicked = () => {
      el.querySelector('#zone-label').innerHTML = icon('plus') + ' ' + (picked.length ? 'Добавить ещё файлы' : defaultLabel);
      el.querySelector('#picked').innerHTML = picked.map((f, i) => `
        <span class="pick-item"><span class="pick-name">${esc(f.name)}</span>
          <span class="muted small">${fmtSize(f.size)}</span>
          <button type="button" class="icon-btn" data-unpick="${i}" aria-label="Убрать">${icon('x')}</button></span>`).join('')
        + (picked.length > 1 ? `<span class="muted small">Всего: ${picked.length} · ${fmtSize(picked.reduce((s, f) => s + f.size, 0))}</span>` : '');
    };
    const addFiles = (files) => {
      for (const f of files) {
        if (!picked.some((p) => p.name === f.name && p.size === f.size && p.lastModified === f.lastModified)) picked.push(f);
      }
      showPicked();
    };
    showPicked();
    fileInput.addEventListener('change', () => { addFiles([...fileInput.files]); fileInput.value = ''; });
    el.querySelector('#picked').addEventListener('click', (e) => {
      const b = e.target.closest('[data-unpick]');
      if (b) { picked.splice(+b.dataset.unpick, 1); showPicked(); }
    });
    zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('over'); });
    zone.addEventListener('dragleave', () => zone.classList.remove('over'));
    zone.addEventListener('drop', (e) => {
      e.preventDefault();
      zone.classList.remove('over');
      addFiles([...e.dataTransfer.files]);
    });

    const setProgress = (p, text) => {
      prog.hidden = p == null;
      prog.firstElementChild.style.width = `${Math.round((p || 0) * 100)}%`;
      if (text) form.querySelector('button[type=submit]').textContent = text;
    };

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = form.body.value.trim();
      const files = [...picked];
      if (!body && !files.length) return toast('Добавь текст или файл');
      const btn = form.querySelector('button[type=submit]');
      btn.disabled = true;
      const failed = [];
      let done = 0;
      try {
        const device = deviceName();
        if (body) {
          const { error } = await db.from('drops').insert({ kind: 'text', body, device });
          if (error) throw error;
          form.body.value = '';
        }
        const total = files.reduce((s, f) => s + f.size, 0) || 1;
        let sent = 0;
        for (const [n, f] of files.entries()) {
          if (f.size > MAX_FILE) { failed.push(`${f.name}: больше ${MAX_FILE / 1048576} МБ`); continue; }
          const base = `${user.id}/${crypto.randomUUID()}/${safeName(f.name)}`;
          const chunks = Math.max(1, Math.ceil(f.size / CHUNK));
          const uploaded = [];
          try {
            for (let i = 0; i < chunks; i++) {
              const part = f.slice(i * CHUNK, Math.min(f.size, (i + 1) * CHUNK));
              const path = chunks > 1 ? `${base}.part${i}` : base;
              setProgress(sent / total, `${files.length > 1 ? `${n + 1}/${files.length} · ` : ''}${chunks > 1 ? `часть ${i + 1}/${chunks} · ` : ''}${f.name}`);
              const up = await db.storage.from('drops').upload(path, part, {
                contentType: chunks > 1 ? 'application/octet-stream' : f.type || 'application/octet-stream',
              });
              if (up.error) throw up.error;
              uploaded.push(path);
              sent += part.size;
            }
            const { error } = await db.from('drops').insert({
              kind: 'file', file_path: base, file_name: f.name, file_size: f.size, mime: f.type, device, chunks,
            });
            if (error) throw error;
            done++;
            picked = picked.filter((p) => p !== f);
          } catch (err) {
            console.error(f.name, err);
            if (uploaded.length) await db.storage.from('drops').remove(uploaded);   // не оставляем мусор
            failed.push(`${f.name}: ${err.message || err}`);
          }
        }
        showPicked();
        if (failed.length) toast(`Отправлено ${done} из ${files.length}. Не вышло: ${failed.join('; ')}`, 6000);
        else toast(files.length > 1 ? `Отправлено файлов: ${done}` : 'Отправлено на все устройства');
        await load();
      } catch (err) {
        console.error(err);
        toast('Ошибка: ' + (err.message || err));
      } finally {
        setProgress(null, 'Отправить на все устройства');
        btn.disabled = false;
      }
    });

    // Буфер обмена в одно касание: вставить → сразу отправить на все устройства
    el.querySelector('#paste-send').addEventListener('click', async () => {
      try {
        if (navigator.clipboard.read) {
          const clip = await navigator.clipboard.read();
          for (const it of clip) {
            const type = it.types.find((t) => t.startsWith('image/'));
            if (type) {
              const blob = await it.getType(type);
              const ext = type.split('/')[1].replace('jpeg', 'jpg');
              const stamp = new Date().toLocaleString('sv').replace(/[: ]/g, '-');
              picked.push(new File([blob], `clipboard-${stamp}.${ext}`, { type }));
              showPicked();
              return form.requestSubmit();
            }
          }
        }
        const text = (await navigator.clipboard.readText()).trim();
        if (!text) return toast('Буфер обмена пуст');
        form.body.value = text;
        form.requestSubmit();
      } catch (e) {
        console.warn(e);
        toast('Нет доступа к буферу — разреши вставку или вставь вручную (Ctrl+V)', 4000);
        form.body.focus();
      }
    });
    // Скопировать самый свежий текст (без ожидания сети — для iOS важно)
    el.querySelector('#copy-last').addEventListener('click', async () => {
      const last = [...byId.values()].find((d) => d.kind === 'text');
      if (!last) return toast('Текстов пока нет');
      try { await navigator.clipboard.writeText(last.body); toast('Скопировано: ' + last.body.slice(0, 40)); }
      catch { toast('Не удалось скопировать'); }
    });
    el.querySelector('#open-room').addEventListener('click', () => openRoomSheet(db));
    // Ctrl+V на странице с картинкой/файлом — добавить к отправке
    el.addEventListener('paste', (e) => {
      const files = [...(e.clipboardData?.files || [])];
      if (files.length && e.target !== form.body) { e.preventDefault(); addFiles(files); }
      else if (files.length && !e.clipboardData.getData('text')) { e.preventDefault(); addFiles(files); }
    });

    // Полная очистка — с подтверждением
    el.querySelector('#clear-all').addEventListener('click', () => {
      const all = [...byId.values()];
      const size = all.reduce((s, d) => s + (d.file_size || 0), 0);
      confirmSheet({
        title: 'Очистить MalmDrop?',
        text: `Будет удалено всё: ${all.length} ${all.length === 1 ? 'элемент' : 'элементов'}${size ? `, ${fmtSize(size)}` : ''} — на всех устройствах. Отменить нельзя.`,
        ok: 'Да, удалить всё',
        onOk: async () => {
          const paths = all.filter((d) => d.kind === 'file').flatMap(partPaths);
          for (let i = 0; i < paths.length; i += 500) await db.storage.from('drops').remove(paths.slice(i, i + 500));
          const ids = all.map((d) => d.id);
          for (let i = 0; i < ids.length; i += 200) await db.from('drops').delete().in('id', ids.slice(i, i + 200));
          ready.clear();
          toast('MalmDrop очищен');
          await load();
        },
      });
    });

    async function remove(d) {
      if (d.kind === 'file') await db.storage.from('drops').remove(partPaths(d));
      await db.from('drops').delete().eq('id', d.id);
    }

    const ready = new Map();   // id → File, уже скачанный и готовый к сохранению
    let thumbs = {};            // id → ссылка на превью картинки
    let signed = {};            // id → подписанная ссылка на файл (для перетаскивания)
    let byId = new Map();       // id → запись drops (чтобы не ходить в базу по нажатию)

    async function load() {
      const { data, error } = await db.from('drops').select('*').order('created_at', { ascending: false });
      if (error) { list.innerHTML = `<div class="card"><p>${esc(error.message)}</p></div>`; return; }

      // Автоочистка старых элементов
      const cutoff = Date.now() - KEEP_DAYS * 86400e3;
      const old = data.filter((d) => new Date(d.created_at).getTime() < cutoff);
      if (old.length) { await Promise.all(old.map(remove)); }
      const items = data.filter((d) => !old.includes(d));
      byId = new Map(items.map((d) => [d.id, d]));

      const used = items.reduce((s, d) => s + (d.file_size || 0), 0);
      el.querySelector('#usage').textContent =
        `Занято ${fmtSize(used)} из ${fmtSize(QUOTA)} · хранится ${KEEP_DAYS} дней`;
      el.querySelector('#clear-all').hidden = !items.length;

      // Подписанные ссылки на час (одним запросом) — для превью картинок и перетаскивания файлов на ПК
      const singles = items.filter((d) => d.kind === 'file' && d.chunks <= 1);
      thumbs = {};
      signed = {};
      if (singles.length) {
        try {
          const { data: urls } = await db.storage.from('drops').createSignedUrls(singles.map((d) => d.file_path), 3600);
          (urls || []).forEach((u, i) => {
            if (!u.signedUrl) return;
            signed[singles[i].id] = u.signedUrl;
            if (/^image\//.test(singles[i].mime || '')) thumbs[singles[i].id] = u.signedUrl;
          });
        } catch (e) { console.warn('signed urls', e); }   // без превью и перетаскивания, но список покажем
      }

      list.innerHTML = items.length
        ? items.map(item).join('')
        : `<div class="card"><p>Пока пусто. Отправь что-нибудь — оно появится на всех устройствах.</p></div>`;
    }

    function item(d) {
      const meta = `<span class="muted small">${esc(d.device || '')} · ${timeAgo(d.created_at)}</span>`;
      let content;
      if (d.kind === 'text') {
        content = `<div class="drop-text">${linkify(esc(d.body))}</div>`;
      } else {
        const img = thumbs[d.id]
          ? `<img class="drop-img" src="${esc(thumbs[d.id])}" alt="${esc(d.file_name)}" loading="lazy" onerror="this.remove()">`
          : '';
        content = `${img}<div class="drop-file">${icon(img ? 'image' : 'file')} <b>${esc(d.file_name)}</b> <span class="muted small">${fmtSize(d.file_size)}</span></div>`;
      }
      const isReady = ready.has(d.id);
      const actions = d.kind === 'text'
        ? `<button class="secondary sm" data-act="copy" data-id="${d.id}">${icon('copy')} Копировать</button>`
        : `<button class="${isReady ? '' : 'secondary '}sm" data-act="open" data-id="${d.id}">${isReady ? `${icon('share')} Сохранить` : `${icon('download')} Скачать`}</button>`
          + (thumbs[d.id] && navigator.clipboard?.write && window.ClipboardItem ? `<button class="secondary sm" data-act="copyimg" data-id="${d.id}">${icon('copy')} Копировать</button>` : '');
      // На ПК карточку можно перетащить: файл — в папку/другое приложение, текст — в любое поле
      const drag = d.kind === 'text' || signed[d.id] ? `draggable="true" data-drag="${d.id}"` : '';
      return `<div class="card drop" ${drag}>
        ${content}
        <div class="drop-foot">${meta}<span class="btn-row">${actions}
          <button class="secondary sm" data-act="del" data-id="${d.id}" aria-label="Удалить">${icon('trash')}</button></span></div>
      </div>`;
    }

    // ---------- перетаскивание на ПК ----------
    // Chrome/Edge: DownloadURL — файл «бросается» как настоящий файл (в папку, Telegram, Claude и т.д.).
    // Небольшие файлы заранее скачиваются при наведении, чтобы приложить их к перетаскиванию как File.
    const blobs = new Map();
    list.addEventListener('mouseover', (e) => {
      const card = e.target.closest('[data-drag]');
      const d = card && byId.get(card.dataset.drag);
      if (!d || d.kind !== 'file' || blobs.has(d.id) || !signed[d.id] || d.file_size > 15 * 1024 * 1024) return;
      blobs.set(d.id, null);
      fetch(signed[d.id]).then((r) => r.blob())
        .then((b) => blobs.set(d.id, new File([b], d.file_name, { type: d.mime || b.type || 'application/octet-stream' })))
        .catch(() => blobs.delete(d.id));
    });
    list.addEventListener('dragstart', (e) => {
      const card = e.target.closest('[data-drag]');
      const d = card && byId.get(card.dataset.drag);
      if (!d) return;
      const dt = e.dataTransfer;
      dt.effectAllowed = 'copy';
      if (d.kind === 'text') { dt.setData('text/plain', d.body); return; }
      const url = signed[d.id];
      dt.setData('DownloadURL', `${d.mime || 'application/octet-stream'}:${d.file_name.replace(/:/g, '_')}:${url}`);
      dt.setData('text/uri-list', url);
      const f = blobs.get(d.id);
      if (f) { try { dt.items.add(f); } catch { /* браузер не разрешает прикладывать файлы */ } }
    });

    // Картинку — в буфер обмена (потом Ctrl+V / ⌘V в Claude, Telegram и т.п.)
    async function copyImage(d) {
      const png = (async () => {
        const b = blobs.get(d.id) || await fetch(signed[d.id] || thumbs[d.id]).then((r) => r.blob());
        if (b.type === 'image/png') return b;
        const bmp = await createImageBitmap(b);
        const c = Object.assign(document.createElement('canvas'), { width: bmp.width, height: bmp.height });
        c.getContext('2d').drawImage(bmp, 0, 0);
        return new Promise((res) => c.toBlob(res, 'image/png'));
      })();
      try {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
        toast('Картинка скопирована — вставь через Ctrl+V');
      } catch (e) {
        toast('Не удалось скопировать картинку');
      }
    }

    const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

    // Скачивает файл (все части) внутрь приложения и возвращает File
    async function fetchFile(d, btn) {
      const parts = [];
      const paths = partPaths(d);
      for (let i = 0; i < paths.length; i++) {
        btn.textContent = paths.length > 1 ? `${i + 1}/${paths.length}…` : 'Загрузка…';
        const { data, error } = await db.storage.from('drops').download(paths[i]);
        if (error) throw error;
        parts.push(data);
      }
      return new File(parts, d.file_name, { type: d.mime || 'application/octet-stream' });
    }

    function saveToDisk(file) {
      const url = URL.createObjectURL(file);
      const a = Object.assign(document.createElement('a'), { href: url, download: file.name });
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }

    // iPhone/iPad: системное «Поделиться» открывается только сразу по нажатию, поэтому
    // 1-е нажатие — скачиваем файл внутрь приложения, 2-е («Сохранить ↗») — открываем «Поделиться»
    // → «Сохранить изображение» / «Сохранить в Файлы». На ПК файл сохраняется сразу.
    async function onDownload(d, btn) {
      const file = ready.get(d.id);
      if (file) {
        if (isIOS && navigator.canShare?.({ files: [file] })) {
          try { await navigator.share({ files: [file] }); } catch (e) { if (e.name !== 'AbortError') saveToDisk(file); }
        } else {
          saveToDisk(file);
        }
        return;
      }
      btn.disabled = true;
      try {
        const f = await fetchFile(d, btn);
        if (isIOS && navigator.canShare?.({ files: [f] })) {
          ready.set(d.id, f);
          btn.innerHTML = `${icon('share')} Сохранить`;
          btn.classList.remove('secondary');
          toast('Готово — нажми «Сохранить»');
        } else {
          btn.innerHTML = `${icon('download')} Скачать`;
          saveToDisk(f);
        }
      } catch (e) {
        btn.innerHTML = `${icon('download')} Скачать`;
        toast('Не удалось скачать: ' + (e.message || e));
      } finally {
        btn.disabled = false;
      }
    }

    list.addEventListener('click', async (e) => {
      const b = e.target.closest('button[data-act]');
      if (!b) return;
      const id = b.dataset.id;
      const d = byId.get(id);   // без запроса к базе: iOS разрешает копирование/«Поделиться» только сразу по нажатию
      if (!d) return;
      if (b.dataset.act === 'copy') {
        try { await navigator.clipboard.writeText(d.body); toast('Скопировано'); }
        catch { toast('Не удалось скопировать'); }
      } else if (b.dataset.act === 'open') {
        await onDownload(d, b);
      } else if (b.dataset.act === 'copyimg') {
        await copyImage(d);
      } else if (b.dataset.act === 'del') {
        ready.delete(id);
        await remove(d);
        await load();
      }
    });
    await load();

    if (channel) db.removeChannel(channel);
    channel = db
      .channel('drops-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'drops' }, () => {
        if (document.body.contains(list)) load();
      })
      .subscribe();
  },
};

// Ключи Storage допускают только латиницу/цифры и часть знаков — кириллицу и пробелы заменяем.
// Настоящее имя файла хранится в drops.file_name.
function safeName(name) {
  const clean = name.normalize('NFKD').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');
  return (clean || 'file').slice(-100);
}

function linkify(html) {
  return html.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
}
