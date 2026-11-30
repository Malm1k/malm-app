// AirDrop: передача текста и файлов между своими устройствами (iPhone, iPad, ПК).
// Данные: таблица public.drops + приватный бакет Storage «drops» (папка = id пользователя).
// Новые элементы приходят мгновенно через Supabase Realtime.
import { getDb } from '../db.js';
import { getUser, renderLogin } from '../auth.js';
import { esc, deviceName, timeAgo, fmtSize, toast } from '../ui.js';

const MAX_FILE = 50 * 1024 * 1024;
let channel = null;

export default {
  id: 'airdrop',
  title: 'AirDrop',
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
            <span id="zone-label">＋ Выбрать файлы или перетащить сюда (до 50 МБ)</span>
          </label>
          <button type="submit">Отправить на все устройства</button>
        </form>
      </div>
      <div id="drops"></div>`;

    const form = el.querySelector('#drop-form');
    const list = el.querySelector('#drops');
    const zone = el.querySelector('#zone');
    const fileInput = form.files;

    const showPicked = () => {
      const n = fileInput.files.length;
      el.querySelector('#zone-label').textContent = n ? `Выбрано файлов: ${n}` : '＋ Выбрать файлы или перетащить сюда (до 50 МБ)';
    };
    fileInput.addEventListener('change', showPicked);
    zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('over'); });
    zone.addEventListener('dragleave', () => zone.classList.remove('over'));
    zone.addEventListener('drop', (e) => {
      e.preventDefault();
      zone.classList.remove('over');
      fileInput.files = e.dataTransfer.files;
      showPicked();
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = form.body.value.trim();
      const files = [...fileInput.files];
      if (!body && !files.length) return toast('Добавь текст или файл');
      const btn = form.querySelector('button[type=submit]');
      btn.disabled = true;
      btn.textContent = 'Отправка…';
      try {
        const device = deviceName();
        if (body) {
          const { error } = await db.from('drops').insert({ kind: 'text', body, device });
          if (error) throw error;
        }
        for (const f of files) {
          if (f.size > MAX_FILE) { toast(`${f.name}: больше 50 МБ`); continue; }
          const path = `${user.id}/${crypto.randomUUID()}/${f.name}`;
          const up = await db.storage.from('drops').upload(path, f, { contentType: f.type || undefined });
          if (up.error) throw up.error;
          const { error } = await db.from('drops').insert({
            kind: 'file', file_path: path, file_name: f.name, file_size: f.size, mime: f.type, device,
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
        btn.disabled = false;
        btn.textContent = 'Отправить на все устройства';
      }
    });

    async function load() {
      const { data, error } = await db.from('drops').select('*').order('created_at', { ascending: false }).limit(50);
      if (error) { list.innerHTML = `<div class="card"><p>${esc(error.message)}</p></div>`; return; }
      if (!data.length) { list.innerHTML = `<div class="card"><p>Пока пусто. Отправь что-нибудь — оно появится на всех устройствах.</p></div>`; return; }
      list.innerHTML = data.map(item).join('');
    }

    function item(d) {
      const meta = `<span class="muted small">${esc(d.device || '')} · ${timeAgo(d.created_at)}</span>`;
      const content = d.kind === 'text'
        ? `<div class="drop-text">${linkify(esc(d.body))}</div>`
        : `<div class="drop-file">📄 <b>${esc(d.file_name)}</b> <span class="muted small">${fmtSize(d.file_size)}</span></div>`;
      const actions = d.kind === 'text'
        ? `<button class="secondary sm" data-act="copy" data-id="${d.id}">Копировать</button>`
        : `<button class="secondary sm" data-act="open" data-id="${d.id}">Открыть</button>`;
      return `<div class="card drop" data-id="${d.id}">
        ${content}
        <div class="drop-foot">${meta}<span class="btn-row">${actions}
          <button class="secondary sm" data-act="del" data-id="${d.id}" aria-label="Удалить">✕</button></span></div>
      </div>`;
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
        const { data, error } = await db.storage.from('drops').createSignedUrl(d.file_path, 600, { download: d.file_name });
        if (error) return toast(error.message);
        window.open(data.signedUrl, '_blank');
      } else if (b.dataset.act === 'del') {
        if (d.file_path) await db.storage.from('drops').remove([d.file_path]);
        await db.from('drops').delete().eq('id', d.id);
        await load();
      }
    });

    await load();

    // Realtime: обновляем список, когда что-то пришло с другого устройства
    if (channel) db.removeChannel(channel);
    channel = db
      .channel('drops-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'drops' }, () => {
        if (document.body.contains(list)) load();
      })
      .subscribe();
  },
};

function linkify(html) {
  return html.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
}
