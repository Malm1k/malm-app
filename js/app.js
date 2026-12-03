// Точка входа: простой роутер по хэшу (#/home, #/settings ...).
// Новые разделы добавляются в js/modules/index.js — больше ничего трогать не нужно.
import { modules } from './modules/index.js';
import './install.js';
import { handleAuthRedirect } from './auth.js';
import { initOffline } from './offline.js';
import { initSearch } from './search.js';

const view = document.getElementById('view');
const title = document.getElementById('page-title');
const tabbar = document.getElementById('tabbar');

function renderTabbar() {
  tabbar.innerHTML = modules
    .filter((m) => m.inTabbar !== false)
    .map((m) => `<a href="#/${m.id}" data-id="${m.id}"><span class="ico">${m.icon}</span>${m.tab || m.title}</a>`)
    .join('');
}

async function route() {
  const id = location.hash.replace(/^#\/?/, '').split('/')[0] || modules[0].id;
  const mod = modules.find((m) => m.id === id) || modules[0];

  title.textContent = mod.title;
  document.title = `${mod.title} · MALM`;
  tabbar.querySelectorAll('a').forEach((a) => a.classList.toggle('active', a.dataset.id === mod.id));

  // Каждый экран рисуется в свой контейнер: если пользователь ушёл на другую вкладку, пока старый экран
  // ещё грузился, старый код пишет в оторванный от страницы контейнер и ничего не ломает.
  view.innerHTML = '';
  const box = document.createElement('div');
  box.className = 'screen';
  view.append(box);
  try {
    await mod.render(box);
  } catch (err) {
    console.error(err);
    if (box.isConnected) box.innerHTML = `<div class="card"><h2>Ошибка</h2><p>${String(err.message || err).slice(0, 300)}</p></div>`;
  }
  window.scrollTo(0, 0);
}

renderTabbar();
initOffline();
initSearch();
// Если открыли по ссылке из письма (подтверждение / сброс пароля) — сначала разбираем её
await handleAuthRedirect().catch((e) => console.warn('auth redirect', e));
window.addEventListener('hashchange', route);
route();

// Service worker: кэш для быстрого запуска и офлайна.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('SW:', e));
  });
}
