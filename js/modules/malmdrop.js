// MalmDrop: передача текста и файлов между своими устройствами (iPhone, iPad, ПК).
// Данные: таблица public.drops + приватный бакет Storage «drops» (папка = id пользователя).
// Бесплатный Supabase: максимум 50 МБ на объект и 1 ГБ всего. Поэтому файлы > 45 МБ режутся на части
// (<path>.part0, .part1 ...), а при скачивании собираются обратно. Файлы старше KEEP_DAYS удаляются сами.
import { getDb } from '../db.js';
import { getUser, renderLogin } from '../auth.js';
import { esc, deviceName, timeAgo, fmtSize, toast } from '../ui.js';

const CHUNK = 45 * 1024 * 1024;
const MAX_FILE = 500 * 1024 * 1024;
const QUOTA = 1024 * 1024 * 1024;
const KEEP_DAYS = 7;
let channel = null;

const partPaths = (d) => (d.chunks > 1 ? Array.from({ length: d.chunks }, (_, i) => `${d.file_path}.part${i}`) : [d.file_path]);

export default {
  id: 'drop',
  title: 'MalmDrop',
  icon: '⇄',
  async render(el) {
    const user = await getUser();
    if (!user) return renderLogin(el, () => this.render(el), 'Войди, чтобы передавать файлы');
    const db = await getDb();

    el.innerHTML = `
      <div class="card">
        <form id="drop-form" class="stack">
          <textarea name="body" rows="3" placeholder="Текст или ссылка…"></textarea>
          <label class="drop-zone" id="zone">
            <input type="file" name="files" multiple hidden>
            <span id="zone-label"></span>
          </label>
          <div class="progress" id="prog" hidden><div></div></div>
          <button type="submit">Отправить на все устройства</button>
        </form>
        <p class="muted small" style="margin-top:10px" id="usage"></p>
      </div>
      <div id="drops"></div>`;

    const form = el.querySelector('#drop-form');
    const list = el.querySelector('#drops');
    const zone = el.querySelector('#zone');
    const prog = el.querySelector('#prog');
    const fileInput = form.files;
    const defaultLabel = `＋ Выбрать файлы или перетащить сюда (до ${MAX_FILE / 1048576} МБ)`;

    const showPicked = () => {
      const fs = [...fileInput.files];
      el.querySelector('#zone-label').textContent = fs.length
        ? `Выбрано: ${fs.length} (${fmtSize(fs.reduce((s, f) => s + f.size, 0))})`
        : defaultLabel;
    };
    showPicked();
    fileInput.addEventListener('change', showPicked);
    zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('over'); });
    zone.addEventListener('dragleave', () => zone.classList.remove('over'));
    zone.addEventListener('drop', (e) => {
      e.preventDefault();
      zone.classList.remove('over');
      fileInput.files = e.dataTransfer.files;
      showPicked();
    });

    const setProgress = (p, text) => {
      prog.hidden = p == null;
      prog.firstElementChild.style.width = `${Math.round((p || 0) * 100)}%`;
      if (text) form.querySelector('button[type=submit]').textContent = text;
    };

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = form.body.value.trim();
      const files = [...fileInput.files];
      if (!body && !files.length) return toast('Добавь текст или файл');
      const btn = form.querySelector('button[type=submit]');
      btn.disabled = true;
      try {
        const device = deviceName();
        if (body) {
          const { error } = await db.from('drops').insert({ kind: 'text', body, device });
          if (error) throw error;
        }
        const total = files.reduce((s, f) => s + f.size, 0);
        let sent = 0;
        for (const f of files) {
          if (f.size > MAX_FILE) { toast(`${f.name}: больше ${MAX_FILE / 1048576} МБ`); continue; }
          const base = `${user.id}/${crypto.randomUUID()}/${safeName(f.name)}`;
          const chunks = Math.max(1, Math.ceil(f.size / CHUNK));
          for (let i = 0; i < chunks; i++) {
            const part = f.slice(i * CHUNK, Math.min(f.size, (i + 1) * CHUNK));
            const path = chunks > 1 ? `${base}.part${i}` : base;
            setProgress(sent / total, chunks > 1 ? `${f.name}: часть ${i + 1}/${chunks}…` : `Загрузка ${f.name}…`);
            const up = await db.storage.from('drops').upload(path, part, {
              contentType: chunks > 1 ? 'application/octet-stream' : f.type || undefined,
            });
            if (up.error) throw up.error;
            sent += part.size;
          }
          const { error } = await db.from('drops').insert({
            kind: 'file', file_path: base, file_name: f.name, file_size: f.size, mime: f.type, device, chunks,
          });
          if (error) throw error;
        }
        form.reset();
        showPicked();
        toast('Отправлено ✓');
        await load();
      } catch (err) {
        console.error(err);
        toast('Ошибка: ' + (err.message || err));
      } finally {
        setProgress(null, 'Отправить на все устройства');
        btn.disabled = false;
      }
    });

    async function remove(d) {
      if (d.kind === 'file') await db.storage.from('drops').remove(partPaths(d));
      await db.from('drops').delete().eq('id', d.id);
    }

    async function load() {
      const { data, error } = await db.from('drops').select('*').order('created_at', { ascending: false });
      if (error) { list.innerHTML = `<div class="card"><p>${esc(error.message)}</p></div>`; return; }

      // Автоочистка старых элементов
      const cutoff = Date.now() - KEEP_DAYS * 86400e3;
      const old = data.filter((d) => new Date(d.created_at).getTime() < cutoff);
      if (old.length) { await Promise.all(old.map(remove)); }
      const items = data.filter((d) => !old.includes(d));

      const used = items.reduce((s, d) => s + (d.file_size || 0), 0);
      el.querySelector('#usage').textContent =
        `Занято ${fmtSize(used)} из ${fmtSize(QUOTA)} · элементы хранятся ${KEEP_DAYS} дней`;

      list.innerHTML = items.length
        ? items.map(item).join('')
        : `<div class="card"><p>Пока пусто. Отправь что-нибудь — оно появится на всех устройствах.</p></div>`;
    }

    function item(d) {
      const meta = `<span class="muted small">${esc(d.device || '')} · ${timeAgo(d.created_at)}</span>`;
      const content = d.kind === 'text'
        ? `<div class="drop-text">${linkify(esc(d.body))}</div>`
        : `<div class="drop-file">📄 <b>${esc(d.file_name)}</b> <span class="muted small">${fmtSize(d.file_size)}</span></div>`;
      const actions = d.kind === 'text'
        ? `<button class="secondary sm" data-act="copy" data-id="${d.id}">Копировать</button>`
        : `<button class="secondary sm" data-act="open" data-id="${d.id}">Скачать</button>`;
      return `<div class="card drop">
        ${content}
        <div class="drop-foot">${meta}<span class="btn-row">${actions}
          <button class="secondary sm" data-act="del" data-id="${d.id}" aria-label="Удалить">✕</button></span></div>
      </div>`;
    }

    async function download(d, btn) {
      // Один кусок — обычная ссылка (быстро, без загрузки в память)
      if (d.chunks <= 1) {
        const { data, error } = await db.storage.from('drops').createSignedUrl(d.file_path, 600, { download: d.file_name });
        if (error) return toast(error.message);
        return window.open(data.signedUrl, '_blank');
      }
      // Несколько частей — скачиваем и склеиваем
      const parts = [];
      const paths = partPaths(d);
      for (let i = 0; i < paths.length; i++) {
        btn.textContent = `${i + 1}/${paths.length}…`;
        const { data, error } = await db.storage.from('drops').download(paths[i]);
        if (error) { btn.textContent = 'Скачать'; return toast(error.message); }
        parts.push(data);
      }
      btn.textContent = 'Скачать';
      const file = new File(parts, d.file_name, { type: d.mime || 'application/octet-stream' });
      // На iPhone/iPad удобнее через «Поделиться» → «Сохранить в Файлы»
      if (navigator.canShare?.({ files: [file] }) && /iPhone|iPad/.test(navigator.userAgent)) {
        try { await navigator.share({ files: [file] }); return; } catch { /* отменили — скачаем обычно */ }
      }
      const url = URL.createObjectURL(file);
      const a = Object.assign(document.createElement('a'), { href: url, download: d.file_name });
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }

    list.addEventListener('click', async (e) => {
      const b = e.target.closest('button[data-act]');
      if (!b) return;
      const { data: d } = await db.from('drops').select('*').eq('id', b.dataset.id).single();
      if (!d) return;
      if (b.dataset.act === 'copy') {
        await navigator.clipboard.writeText(d.body);
        toast('Скопировано');
      } else if (b.dataset.act === 'open') {
        b.disabled = true;
        try { await download(d, b); } finally { b.disabled = false; }
      } else if (b.dataset.act === 'del') {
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
