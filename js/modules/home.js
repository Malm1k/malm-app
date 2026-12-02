// Главный экран: список задач. Синхронизируется между устройствами (таблица public.tasks + Realtime).
import { getDb } from '../db.js';
import { getUser, renderLogin } from '../auth.js';
import { esc, timeAgo, toast } from '../ui.js';
import { renderCurrencyWidget } from '../currency-widget.js';

let channel = null;

export default {
  id: 'home',
  title: 'Задачи',
  icon: '✓',
  async render(el) {
    el.innerHTML = '<div id="fx"></div><div id="tasks-root"></div>';
    renderCurrencyWidget(el.querySelector('#fx'));
    const root = el.querySelector('#tasks-root');
    const user = await getUser();
    if (!user) return renderLogin(root, () => this.render(el), 'Войди, чтобы видеть задачи');
    const db = await getDb();

    root.innerHTML = `
      <div class="card">
        <form id="task-form" class="stack">
          <input name="title" placeholder="Новая задача…" autocomplete="off" required>
          <textarea name="description" rows="2" placeholder="Описание (необязательно)" hidden></textarea>
          <div class="btn-row">
            <button type="submit">Добавить</button>
            <button type="button" class="secondary" id="toggle-desc">+ Описание</button>
          </div>
        </form>
      </div>
      <div id="tasks"></div>`;

    const form = root.querySelector('#task-form');
    const listEl = root.querySelector('#tasks');
    let tasks = [];
    let editing = null;
    let showDone = false;

    root.querySelector('#toggle-desc').addEventListener('click', (e) => {
      form.description.hidden = !form.description.hidden;
      e.target.textContent = form.description.hidden ? '+ Описание' : '− Описание';
      if (!form.description.hidden) form.description.focus();
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const title = form.title.value.trim();
      if (!title) return;
      const description = form.description.value.trim() || null;
      const { data, error } = await db.from('tasks').insert({ title, description }).select().single();
      if (error) return toast(error.message);
      tasks.unshift(data);
      form.reset();
      draw();
      form.title.focus();
    });

    async function load() {
      const { data, error } = await db.from('tasks').select('*').order('created_at', { ascending: false });
      if (error) { listEl.innerHTML = `<div class="card"><p>${esc(error.message)}</p></div>`; return; }
      tasks = data;
      draw();
    }

    function draw() {
      const open = tasks.filter((t) => !t.done);
      const done = tasks.filter((t) => t.done).sort((a, b) => (b.done_at || '').localeCompare(a.done_at || ''));
      listEl.innerHTML = `
        <div class="card task-list">
          ${open.length ? open.map(row).join('') : '<p class="muted">Активных задач нет 🎉</p>'}
        </div>
        ${done.length ? `
          <button class="secondary sm" id="show-done" style="margin:4px 0 12px">
            ${showDone ? 'Скрыть' : 'Показать'} выполненные (${done.length})</button>
          ${showDone ? `<div class="card task-list done-list">${done.map(row).join('')}</div>` : ''}` : ''}`;
    }

    function row(t) {
      if (editing === t.id) {
        return `<div class="task editing" data-id="${t.id}">
          <div class="stack" style="flex:1">
            <input class="e-title" value="${esc(t.title)}">
            <textarea class="e-desc" rows="3" placeholder="Описание">${esc(t.description || '')}</textarea>
            <div class="btn-row">
              <button class="sm" data-act="save">Сохранить</button>
              <button class="secondary sm" data-act="cancel">Отмена</button>
              <button class="secondary sm danger" data-act="del">Удалить</button>
            </div>
          </div></div>`;
      }
      return `<div class="task ${t.done ? 'is-done' : ''}" data-id="${t.id}">
        <button class="check" data-act="toggle" aria-label="${t.done ? 'Вернуть' : 'Выполнено'}">${t.done ? '✓' : ''}</button>
        <div class="task-body" data-act="edit">
          <div class="task-title">${esc(t.title)}</div>
          ${t.description ? `<div class="task-desc">${esc(t.description)}</div>` : ''}
          <div class="muted small">${t.done ? 'выполнено ' + timeAgo(t.done_at) : timeAgo(t.created_at)}</div>
        </div>
        <button class="icon-btn" data-act="del" aria-label="Удалить">✕</button>
      </div>`;
    }

    listEl.addEventListener('click', async (e) => {
      if (e.target.closest('#show-done')) { showDone = !showDone; return draw(); }
      const actEl = e.target.closest('[data-act]');
      if (!actEl) return;
      const id = actEl.closest('.task')?.dataset.id;
      const t = tasks.find((x) => x.id === id);
      if (!t) return;
      const act = actEl.dataset.act;

      if (act === 'toggle') {
        const done = !t.done;
        Object.assign(t, { done, done_at: done ? new Date().toISOString() : null });
        draw();
        const { error } = await db.from('tasks').update({ done, done_at: t.done_at }).eq('id', id);
        if (error) toast(error.message);
      } else if (act === 'edit') {
        editing = id;
        draw();
        listEl.querySelector('.e-title')?.focus();
      } else if (act === 'cancel') {
        editing = null;
        draw();
      } else if (act === 'save') {
        const box = actEl.closest('.task');
        const title = box.querySelector('.e-title').value.trim();
        if (!title) return toast('Название не может быть пустым');
        const description = box.querySelector('.e-desc').value.trim() || null;
        Object.assign(t, { title, description });
        editing = null;
        draw();
        const { error } = await db.from('tasks').update({ title, description }).eq('id', id);
        if (error) toast(error.message);
      } else if (act === 'del') {
        tasks = tasks.filter((x) => x.id !== id);
        editing = null;
        draw();
        const { error } = await db.from('tasks').delete().eq('id', id);
        if (error) toast(error.message);
      }
    });

    await load();

    if (channel) db.removeChannel(channel);
    channel = db
      .channel('tasks-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tasks' }, () => {
        // Не перерисовываем во время редактирования, чтобы не сбить ввод
        if (document.body.contains(listEl) && !editing) load();
      })
      .subscribe();
  },
};
