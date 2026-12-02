// «Напоминания» с умной настройкой уведомлений:
//  • быстрые варианты времени (через 15 мин, вечером, завтра утром…) или своё время;
//  • повтор: каждый день / по будням / каждую неделю / месяц / год;
//  • несколько уведомлений заранее (за 5 мин, 15 мин, 1 ч, 1 день…);
//  • «настойчивый» режим — повторять каждые N минут, пока не отмечу;
//  • отложить на 10 мин / 1 час / завтра утром.
// Push отправляет сервер (malm-tick) по полю next_fire_at. Таблица public.reminders, Realtime.
import { icon, dot } from '../icons.js';
import { getDb } from '../db.js';
import { getUser, renderLogin } from '../auth.js';
import { esc, toast } from '../ui.js';
import { renderPushCard, pushStatus } from '../push.js';
import { cachedSelect, mutate, cacheSet } from '../offline.js';
import { alive, softDelete, trashButton, openTrash } from '../trash.js';
import { local, fromLocal, initialSchedule, advanceRepeat, computeNext, fmtWhen, toInput, fromInput } from '../schedule.js';

let channel = null;
let reload = null;
window.addEventListener('malm:synced', () => reload?.());

const REPEATS = [
  ['none', 'Не повторять'], ['daily', 'Каждый день'], ['weekdays', 'По будням'],
  ['weekly', 'Каждую неделю'], ['monthly', 'Каждый месяц'], ['yearly', 'Каждый год'],
];
const REPEAT_SHORT = { daily: 'ежедневно', weekdays: 'по будням', weekly: 'еженедельно', monthly: 'ежемесячно', yearly: 'ежегодно' };
const OFFSETS = [[0, 'В момент'], [5, 'За 5 мин'], [15, 'За 15 мин'], [60, 'За 1 час'], [180, 'За 3 часа'], [1440, 'За день']];
const NAGS = [[0, 'Выкл'], [5, '5 мин'], [10, '10 мин'], [30, '30 мин'], [60, '1 час']];

// Быстрые варианты времени
function presets() {
  const now = Date.now();
  const N = local(now);
  const at = (dayShift, h, mi = 0) => fromLocal(N.y, N.m, N.d + dayShift, h, mi);
  const list = [
    ['Через 15 мин', now + 15 * 60e3],
    ['Через час', now + 60 * 60e3],
  ];
  if (N.h < 18) list.push(['Сегодня 19:00', at(0, 19)]);
  else if (N.h < 21) list.push(['Сегодня 22:00', at(0, 22)]);
  list.push(['Завтра 9:00', at(1, 9)]);
  const toMon = ((8 - N.wd) % 7) || 7;
  list.push(['Пн 9:00', at(toMon, 9)]);
  return list.map(([label, ts]) => [label, Math.round(ts / 60e3) * 60e3]);
}

const chip = (val, label, on, attr) => `<button type="button" class="chip ${on ? 'on' : ''}" data-${attr}="${val}">${label}</button>`;

export default {
  id: 'reminders',
  title: 'Напоминания',
  tab: 'Напомин.',
  icon: icon('alarm'),
  async render(el) {
    const user = await getUser();
    if (!user) return renderLogin(el, () => this.render(el), 'Войди, чтобы создавать напоминания');
    const db = await getDb();

    let items = [];
    let editing = null;      // id редактируемого или null
    let showDone = false;
    const form = { title: '', note: '', due: presets()[1][1], repeat: 'none', offsets: [0], nag: 0 };

    el.innerHTML = `
      <div class="card" id="push-card" hidden></div>
      <div class="card" id="editor"></div>
      <div id="list"></div>`;

    const pushBox = el.querySelector('#push-card');
    pushStatus().then((st) => {
      if (st === 'on') return;
      pushBox.hidden = false;
      pushBox.innerHTML = '<h2>Уведомления</h2><div id="pc"></div>';
      renderPushCard(pushBox.querySelector('#pc'));
    });

    const editor = el.querySelector('#editor');
    const listEl = el.querySelector('#list');

    function drawEditor() {
      editor.innerHTML = `
        <h2>${editing ? 'Изменить напоминание' : 'Новое напоминание'}</h2>
        <form class="stack" id="rem-form" style="margin-top:12px">
          <input name="title" placeholder="О чём напомнить?" value="${esc(form.title)}" required autocomplete="off">
          <textarea name="note" rows="2" placeholder="Заметка (необязательно)">${esc(form.note)}</textarea>

          <div class="field-label">Когда</div>
          <div class="chips" id="presets">${presets().map(([l, ts]) => chip(ts, l, Math.abs(ts - form.due) < 60e3, 'ts')).join('')}</div>
          <input type="datetime-local" name="due" value="${toInput(form.due)}">

          <div class="field-label">Повтор</div>
          <div class="chips" id="repeat">${REPEATS.map(([v, l]) => chip(v, l, form.repeat === v, 'rep')).join('')}</div>

          <div class="field-label">Напомнить (можно несколько)</div>
          <div class="chips" id="offsets">${OFFSETS.map(([v, l]) => chip(v, l, form.offsets.includes(v), 'off')).join('')}</div>

          <div class="field-label">Настойчиво — повторять, пока не отмечу</div>
          <div class="chips" id="nag">${NAGS.map(([v, l]) => chip(v, l, form.nag === v, 'nag')).join('')}</div>

          <div class="btn-row">
            <button type="submit">${editing ? 'Сохранить' : 'Создать'}</button>
            ${editing ? '<button type="button" class="secondary" id="cancel">Отмена</button>' : ''}
          </div>
        </form>`;

      const f = editor.querySelector('#rem-form');
      f.title.addEventListener('input', () => (form.title = f.title.value));
      f.note.addEventListener('input', () => (form.note = f.note.value));
      f.due.addEventListener('change', () => { if (f.due.value) { form.due = fromInput(f.due.value); drawEditor(); } });
      editor.querySelector('#presets').onclick = (e) => { const b = e.target.closest('[data-ts]'); if (b) { form.due = +b.dataset.ts; drawEditor(); } };
      editor.querySelector('#repeat').onclick = (e) => { const b = e.target.closest('[data-rep]'); if (b) { form.repeat = b.dataset.rep; drawEditor(); } };
      editor.querySelector('#offsets').onclick = (e) => {
        const b = e.target.closest('[data-off]');
        if (!b) return;
        const v = +b.dataset.off;
        form.offsets = form.offsets.includes(v) ? form.offsets.filter((x) => x !== v) : [...form.offsets, v].sort((a, c) => a - c);
        if (!form.offsets.length) form.offsets = [0];
        drawEditor();
      };
      editor.querySelector('#nag').onclick = (e) => { const b = e.target.closest('[data-nag]'); if (b) { form.nag = +b.dataset.nag; drawEditor(); } };
      editor.querySelector('#cancel')?.addEventListener('click', () => { editing = null; reset(); drawEditor(); });

      f.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!form.title.trim()) return;
        const row = {
          title: form.title.trim(),
          note: form.note.trim() || null,
          due_at: new Date(form.due).toISOString(),
          repeat: form.repeat,
          offsets: form.offsets,
          nag_minutes: form.nag || null,
          done: false,
          last_fired_at: null,
        };
        Object.assign(row, initialSchedule(row));
        if (editing) {
          Object.assign(items.find((x) => x.id === editing) || {}, row);
        } else {
          Object.assign(row, { id: crypto.randomUUID(), created_at: new Date().toISOString() });
          items.push(row);
        }
        cacheSet('reminders', items);
        const res = editing
          ? await mutate({ table: 'reminders', op: 'update', id: editing, patch: row })
          : await mutate({ table: 'reminders', op: 'upsert', row });
        if (res.error) return toast(res.error.message);

        toast(res.queued ? 'Сохранено без сети — отправлю на сервер, когда появится интернет'
          : row.next_fire_at ? `Напомню ${fmtWhen(row.next_fire_at)}` : 'Сохранено');
        editing = null;
        reset();
        drawEditor();
        load();
      });
    }

    function reset() {
      Object.assign(form, { title: '', note: '', due: presets()[1][1], repeat: 'none', offsets: [0], nag: 0 });
    }

    async function load() {
      const { data, error } = await cachedSelect('reminders', (q) => q.order('due_at'));
      if (error && !data.length) { listEl.innerHTML = `<div class="card"><p>${esc(error.message)}</p></div>`; return; }
      items = data.slice().sort((a, b) => a.due_at.localeCompare(b.due_at));
      drawList();
    }

    function drawList() {
      const now = Date.now();
      const N = local(now);
      const endToday = fromLocal(N.y, N.m, N.d + 1, 0, 0);
      const endTomorrow = fromLocal(N.y, N.m, N.d + 2, 0, 0);
      const live = alive(items);
      const open = live.filter((r) => !r.done);
      const groups = [
        ['Просрочено', open.filter((r) => new Date(r.due_at) < now)],
        ['Сегодня', open.filter((r) => { const t = +new Date(r.due_at); return t >= now && t < endToday; })],
        ['Завтра', open.filter((r) => { const t = +new Date(r.due_at); return t >= endToday && t < endTomorrow; })],
        ['Позже', open.filter((r) => +new Date(r.due_at) >= endTomorrow)],
      ].filter(([, g]) => g.length);
      const done = live.filter((r) => r.done);

      listEl.innerHTML = `<div class="list-head"><span class="group-title">Мои напоминания</span>${trashButton(items)}</div>`
        + (groups.length ? groups.map(([name, g]) => `
          <div class="group-title ${name === 'Просрочено' ? 'down' : ''}">${name}</div>
          <div class="card rem-list">${g.map(row).join('')}</div>`).join('')
        : '<div class="card"><p class="muted">Напоминаний нет. Создай первое выше</p></div>')
        + (done.length ? `<button class="secondary sm" id="show-done" style="margin:4px 0 12px">${showDone ? 'Скрыть' : 'Показать'} выполненные (${done.length})</button>
          ${showDone ? `<div class="card rem-list">${done.map(row).join('')}</div>` : ''}` : '');
    }

    function row(r) {
      const badges = [];
      if (r.repeat !== 'none') badges.push(`${icon('repeat')} ${REPEAT_SHORT[r.repeat]}`);
      const pre = (r.offsets || []).filter((o) => o > 0).map((o) => (o >= 1440 ? `${o / 1440} д` : o >= 60 ? `${o / 60} ч` : `${o} мин`));
      if (pre.length) badges.push(`${icon('bell')} за ${pre.join(', ')}`);
      if (r.nag_minutes) badges.push(`${icon('loud')} каждые ${r.nag_minutes} мин`);
      const overdue = !r.done && new Date(r.due_at) < Date.now();
      return `<div class="rem ${r.done ? 'is-done' : ''}" data-id="${r.id}">
        <button class="check" data-act="done" aria-label="Выполнено">${r.done ? icon('check') : ''}</button>
        <div class="rem-body" data-act="edit">
          <div class="task-title">${esc(r.title)}</div>
          <div class="small ${overdue ? 'down' : 'muted'}">${fmtWhen(r.due_at)}${r.next_fire_at && !r.done && !overdue && r.next_fire_at !== r.due_at ? ` · уведомление ${fmtWhen(r.next_fire_at)}` : ''}</div>
          ${r.note ? `<div class="task-desc">${esc(r.note)}</div>` : ''}
          ${badges.length ? `<div class="rem-badges">${badges.map((b) => `<span>${b}</span>`).join('')}</div>` : ''}
        </div>
        <div class="rem-actions">
          ${r.done ? '' : `<button class="icon-btn" data-act="snooze" aria-label="Отложить">${icon('moon')}</button>`}
          <button class="icon-btn" data-act="del" aria-label="Удалить">${icon('trash')}</button>
        </div>
        <div class="snooze" hidden>
          <button class="chip" data-snz="10">10 мин</button>
          <button class="chip" data-snz="60">1 час</button>
          <button class="chip" data-snz="180">3 часа</button>
          <button class="chip" data-snz="tomorrow">Завтра 9:00</button>
        </div>
      </div>`;
    }

    listEl.addEventListener('click', async (e) => {
      if (e.target.closest('#show-done')) { showDone = !showDone; return drawList(); }
      if (e.target.closest('[data-trash]')) return openTrash({ table: 'reminders', rows: items, label: (r) => r.title, after: drawList });
      const box = e.target.closest('.rem');
      if (!box) return;
      const r = items.find((x) => x.id === box.dataset.id);
      if (!r) return;

      const snz = e.target.closest('[data-snz]');
      if (snz) {
        const N = local(Date.now());
        const until = snz.dataset.snz === 'tomorrow' ? fromLocal(N.y, N.m, N.d + 1, 9, 0) : Date.now() + +snz.dataset.snz * 60e3;
        const upd = r.repeat === 'none'
          ? { due_at: new Date(until).toISOString(), next_fire_at: new Date(until).toISOString(), last_fired_at: null }
          : { next_fire_at: new Date(until).toISOString() };
        Object.assign(r, upd);
        cacheSet('reminders', items);
        const res = await mutate({ table: 'reminders', op: 'update', id: r.id, patch: upd });
        if (res.error) return toast(res.error.message);
        toast(`Отложено до ${fmtWhen(new Date(until).toISOString())}`);
        return load();
      }

      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'snooze') {
        const s = box.querySelector('.snooze');
        s.hidden = !s.hidden;
      } else if (act === 'done') {
        let upd;
        if (r.done) upd = { done: false, ...initialSchedule({ ...r, last_fired_at: null }) };
        else if (r.repeat !== 'none') upd = advanceRepeat(r);
        else upd = { done: true, next_fire_at: null };
        const wasDone = r.done;
        Object.assign(r, upd);
        cacheSet('reminders', items);
        const res = await mutate({ table: 'reminders', op: 'update', id: r.id, patch: upd });
        if (res.error) return toast(res.error.message);
        if (!wasDone && r.repeat !== 'none') toast(`Готово ✓ Следующий раз: ${fmtWhen(upd.due_at)}`);
        load();
      } else if (act === 'del') {
        if (editing === r.id) { editing = null; reset(); drawEditor(); }
        await softDelete({ table: 'reminders', rows: items, row: r, after: drawList });
      } else if (act === 'edit') {
        editing = r.id;
        Object.assign(form, {
          title: r.title, note: r.note || '', due: +new Date(r.due_at), repeat: r.repeat,
          offsets: r.offsets?.length ? r.offsets : [0], nag: r.nag_minutes || 0,
        });
        drawEditor();
        el.scrollIntoView({ behavior: 'smooth' });
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    });

    drawEditor();
    await load();
    reload = () => { if (document.body.contains(listEl) && !editing) load(); };

    if (channel) db.removeChannel(channel);
    channel = db
      .channel('reminders-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'reminders' }, () => {
        if (document.body.contains(listEl)) load();
      })
      .subscribe();
  },
};

// computeNext экспортируется для отладки из консоли
export { computeNext };
