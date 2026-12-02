// Быстрый поиск по всему приложению: Ctrl+K / ⌘K / «/» или кнопка-лупа в шапке.
// Ищет по разделам, задачам, напоминаниям, MalmDrop, монетам и валютам. Стрелки — выбор, Enter — открыть.
import { modules } from './modules/index.js';
import { cacheGet } from './offline.js';
import { getDb } from './db.js';
import { esc, toast } from './ui.js';
import { icon } from './icons.js';
import { nbuRates, RU_NAMES, fmtRate, flagImg } from './rates.js';
import { coinList } from './modules/crypto.js';

let wrap = null;

const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е');
const has = (q) => (...fields) => fields.some((f) => norm(f).includes(q));

// Перейти в раздел и подсветить запись
function go(hash, id) {
  close();
  if (location.hash !== hash) location.hash = hash;
  if (!id) return;
  let tries = 0;
  const t = setInterval(() => {
    const el = document.querySelector(`[data-id="${CSS.escape(id)}"]`)?.closest('.task, .rem, .card');
    if (el || ++tries > 30) {
      clearInterval(t);
      if (!el) return;
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.classList.add('flash');
      setTimeout(() => el.classList.remove('flash'), 1800);
    }
  }, 100);
}

async function collect(qRaw) {
  const q = norm(qRaw.trim());
  const out = [];
  const m = has(q);
  for (const mod of modules) {
    if (!q || m(mod.title, mod.tab, mod.id)) out.push({ group: 'Разделы', ico: mod.icon, title: mod.title, run: () => go(`#/${mod.id}`) });
  }
  if (!q) {
    out.push({ group: 'Действия', ico: icon('plus'), title: 'Новая задача', run: () => { go('#/home'); setTimeout(() => document.querySelector('#task-form [name=title], input[name=title]')?.focus(), 300); } });
    out.push({ group: 'Действия', ico: icon('alarm'), title: 'Новое напоминание', run: () => go('#/reminders') });
    return out;
  }
  for (const t of (cacheGet('tasks') || []).filter((x) => !x.deleted_at && m(x.title, x.description)).slice(0, 6)) {
    out.push({ group: 'Задачи', ico: icon('check'), title: t.title, sub: t.done ? 'выполнена' : t.description, run: () => go('#/home', t.id) });
  }
  for (const r of (cacheGet('reminders') || []).filter((x) => !x.deleted_at && m(x.title, x.note)).slice(0, 6)) {
    out.push({ group: 'Напоминания', ico: icon('alarm'), title: r.title,
      sub: new Date(r.due_at).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }),
      run: () => go('#/reminders', r.id) });
  }
  return out;
}

// Медленные источники (сеть) — догружаются после первого показа
async function collectSlow(qRaw) {
  const q = norm(qRaw.trim());
  if (q.length < 2) return [];
  const out = [];
  const jobs = [
    (async () => {
      const rates = await nbuRates();
      const up = q.toUpperCase();
      for (const r of rates.filter((x) => x.cc.startsWith(up) || norm(RU_NAMES[x.cc] || x.name).includes(q)).slice(0, 4)) {
        out.push({ group: 'Валюты', ico: flagImg(r.cc), title: `${r.cc} · ${RU_NAMES[r.cc] || r.name}`, sub: `${fmtRate(r.rate)} ₴ по НБУ`, run: () => go('#/home'), order: 1 });
      }
    })(),
    (async () => {
      const list = await coinList();
      const hits = list.filter(([, sym, name]) => sym === q || norm(name) === q)
        .concat(list.filter(([, sym, name]) => sym !== q && norm(name) !== q && (sym.startsWith(q) || norm(name).startsWith(q))).slice(0, 40))
        .slice(0, 5);
      for (const [id, sym, name] of hits) {
        out.push({ group: 'Крипта', ico: icon('coin'), title: name, sub: sym.toUpperCase(), run: () => go(`#/crypto/${encodeURIComponent(id)}`), order: 2 });
      }
    })(),
    (async () => {
      const db = await getDb();
      const { data: { session } } = await db.auth.getSession();
      if (!session) return;
      const like = `%${qRaw.trim().replace(/[%_,()]/g, ' ')}%`;
      const { data } = await db.from('drops').select('id,kind,body,file_name,created_at')
        .or(`body.ilike.${like},file_name.ilike.${like}`).order('created_at', { ascending: false }).limit(5);
      for (const d of data || []) {
        out.push({ group: 'MalmDrop', ico: icon(d.kind === 'file' ? 'file' : 'copy'), title: d.kind === 'file' ? d.file_name : d.body.slice(0, 80),
          sub: d.kind === 'file' ? 'файл' : 'текст — Enter копирует', order: 0,
          run: d.kind === 'file' ? () => go('#/drop', d.id) : async () => {
            close();
            try { await navigator.clipboard.writeText(d.body); toast('Скопировано'); } catch { go('#/drop', d.id); }
          } });
      }
    })(),
  ];
  await Promise.allSettled(jobs);
  return out.sort((a, b) => a.order - b.order);
}

function close() {
  if (!wrap) return;
  const w = wrap;
  wrap = null;
  w.classList.remove('open');
  setTimeout(() => w.remove(), 200);
}

export function openSearch() {
  if (wrap) return wrap.querySelector('input').focus();
  wrap = document.createElement('div');
  wrap.className = 'search-backdrop';
  wrap.innerHTML = `
    <div class="search-box glass" role="dialog" aria-label="Поиск">
      <div class="search-field">${icon('search')}<input type="search" placeholder="Поиск по MALM…" autocomplete="off" enterkeyhint="go"><kbd>Esc</kbd></div>
      <div class="search-results"></div>
      <div class="search-hint muted small"><span><kbd>↑</kbd><kbd>↓</kbd> выбор</span><span><kbd>Enter</kbd> открыть</span><span><kbd>Ctrl</kbd>+<kbd>K</kbd> поиск</span></div>
    </div>`;
  document.body.appendChild(wrap);
  requestAnimationFrame(() => wrap?.classList.add('open'));
  const input = wrap.querySelector('input');
  const box = wrap.querySelector('.search-results');
  let items = [];
  let sel = 0;
  let gen = 0;

  const draw = () => {
    let last = '';
    box.innerHTML = items.length ? items.map((it, i) => {
      const head = it.group !== last ? `<div class="search-group">${esc(it.group)}</div>` : '';
      last = it.group;
      return `${head}<button class="search-item ${i === sel ? 'sel' : ''}" data-i="${i}">
        <span class="search-ico">${it.ico}</span>
        <span class="search-txt"><span>${esc(it.title)}</span>${it.sub ? `<span class="muted small">${esc(it.sub)}</span>` : ''}</span></button>`;
    }).join('') : '<p class="muted search-empty">Ничего не найдено</p>';
    box.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
  };

  let timer;
  const update = async () => {
    const my = ++gen;
    const q = input.value;
    items = await collect(q);
    sel = 0;
    draw();
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const more = await collectSlow(q);
      if (my !== gen || !wrap) return;
      items = items.concat(more);
      draw();
    }, 200);
  };

  input.addEventListener('input', update);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); draw(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); draw(); }
    else if (e.key === 'Enter') { e.preventDefault(); items[sel]?.run(); }
    else if (e.key === 'Escape') close();
  });
  wrap.addEventListener('click', (e) => {
    if (e.target === wrap) return close();
    const b = e.target.closest('.search-item');
    if (b) items[+b.dataset.i]?.run();
  });
  update();
  setTimeout(() => input.focus(), 30);
}

export function initSearch() {
  document.getElementById('search-btn')?.addEventListener('click', openSearch);
  document.addEventListener('keydown', (e) => {
    const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) || document.activeElement?.isContentEditable;
    if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K' || e.code === 'KeyK')) { e.preventDefault(); wrap ? close() : openSearch(); }
    else if (e.key === '/' && !typing && !wrap) { e.preventDefault(); openSearch(); }
    else if (e.key === 'Escape' && wrap) close();
  });
}
