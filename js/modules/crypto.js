// «Крипта»: рынок всех монет (по умолчанию — топ по капитализации), поиск и график монеты.
// Данные: публичный API CoinGecko (без ключа, CORS разрешён). Лимит небольшой (~раз в несколько секунд),
// поэтому ответы кэшируются на 60 с. Графики — lightweight-charts (TradingView, Apache-2.0).
// Маршруты: #/crypto — список, #/crypto/<coin-id> — монета.
import { esc, toast } from '../ui.js';

const API = 'https://api.coingecko.com/api/v3';
const TTL = 60_000;
const PER_PAGE = 250;
const cache = new Map();
let refreshTimer = null;
let chart = null;

const CURRENCIES = { usd: '$', uah: '₴', eur: '€' };
const getCur = () => { try { return localStorage.getItem('malm.cur') || 'usd'; } catch { return 'usd'; } };
const setCur = (c) => { try { localStorage.setItem('malm.cur', c); } catch { /* приватный режим */ } };

async function api(path, ttl = TTL, retry = true) {
  const hit = cache.get(path);
  if (hit && Date.now() - hit.t < ttl) return hit.data;
  const res = await fetch(API + path);
  if (res.status === 429 && !hit && retry) {
    await new Promise((r) => setTimeout(r, 5000));   // одна повторная попытка
    return api(path, ttl, false);
  }
  if (res.status === 429) {
    if (hit) return hit.data;
    throw new Error('CoinGecko просит подождать минуту (лимит запросов)');
  }
  if (!res.ok) throw new Error(`CoinGecko: ошибка ${res.status}`);
  const data = await res.json();
  cache.set(path, { t: Date.now(), data });
  return data;
}

// Полный список монет CoinGecko (~21 тыс.: id, тикер, название). Кэш на сутки в localStorage.
// Нужен, потому что /search отдаёт не больше 25 совпадений и плохо ищет по тикерам.
let allCoins = null;
async function coinList() {
  if (allCoins) return allCoins;
  try {
    const c = JSON.parse(localStorage.getItem('malm.coinlist') || 'null');
    if (c && Date.now() - c.t < 86400e3) return (allCoins = c.list);
  } catch { /* нет кэша */ }
  const data = await api('/coins/list', 86400e3);
  allCoins = data.map((c) => [c.id, c.symbol.toLowerCase(), c.name]);
  try { localStorage.setItem('malm.coinlist', JSON.stringify({ t: Date.now(), list: allCoins })); } catch { /* мало места */ }
  return allCoins;
}

// Переименованные монеты: старый тикер → id в CoinGecko
const ALIASES = { ton: 'the-open-network', toncoin: 'the-open-network' };

// Оценка совпадения: чем больше, тем выше в выдаче (внутри группы — по капитализации)
function matchScore([id, sym, name], q) {
  const n = name.toLowerCase();
  if (ALIASES[q] === id) return 3;
  if (sym === q || n === q || id === q) return 3;
  const prev = n.match(/\(prev\.?\s*([^)]+)\)/);           // «Gram (prev. Toncoin)»
  if (prev && prev[1].trim().startsWith(q)) return 3;
  if (sym.startsWith(q) || n.split(/[\s()\-.]+/).some((w) => w.startsWith(q))) return 2;
  if (n.includes(q) || id.includes(q)) return 1;
  return 0;
}

function money(v, cur = getCur()) {
  if (v == null) return '—';
  const s = CURRENCIES[cur] || '';
  const abs = Math.abs(v);
  const digits = abs >= 1000 ? 0 : abs >= 1 ? 2 : abs >= 0.01 ? 4 : 8;
  return s + v.toLocaleString('ru-RU', { minimumFractionDigits: Math.min(digits, 2), maximumFractionDigits: digits });
}

function big(v, cur = getCur()) {
  if (v == null) return '—';
  const s = CURRENCIES[cur] || '';
  if (v >= 1e12) return `${s}${(v / 1e12).toFixed(2)} трлн`;
  if (v >= 1e9) return `${s}${(v / 1e9).toFixed(2)} млрд`;
  if (v >= 1e6) return `${s}${(v / 1e6).toFixed(2)} млн`;
  return money(v, cur);
}

const pct = (v) => (v == null ? '—' : `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`);
const pctClass = (v) => (v == null ? '' : v >= 0 ? 'up' : 'down');

function sparkline(prices) {
  if (!prices?.length) return '';
  const step = Math.max(1, Math.floor(prices.length / 40));
  const pts = prices.filter((_, i) => i % step === 0);
  const min = Math.min(...pts), max = Math.max(...pts), r = max - min || 1;
  const d = pts.map((p, i) => `${(i / (pts.length - 1)) * 80},${24 - ((p - min) / r) * 22 - 1}`).join(' ');
  const up = pts[pts.length - 1] >= pts[0];
  return `<svg class="spark ${up ? 'up' : 'down'}" viewBox="0 0 80 24" preserveAspectRatio="none"><polyline points="${d}"/></svg>`;
}

function curSwitch() {
  const cur = getCur();
  return `<div class="seg" id="cur">${Object.keys(CURRENCIES)
    .map((c) => `<button class="${c === cur ? 'on' : ''}" data-cur="${c}">${c.toUpperCase()}</button>`).join('')}</div>`;
}

export default {
  id: 'crypto',
  title: 'Крипта',
  icon: '₿',
  async render(el) {
    clearInterval(refreshTimer);
    chart?.remove();
    chart = null;
    const coinId = decodeURIComponent(location.hash.split('/')[2] || '');
    return coinId ? renderCoin(el, coinId) : renderList(el);
  },
};

// ---------------- Список монет ----------------
async function renderList(el) {
  el.innerHTML = `
    <div class="card">
      <div class="crypto-head">
        <input type="search" id="q" placeholder="Поиск: тикер или название (btc, sol, ton…)" autocomplete="off">
        ${curSwitch()}
      </div>
    </div>
    <div class="card coin-list" id="list"><p>Загрузка…</p></div>
    <button class="secondary" id="more" hidden>Показать ещё</button>
    <p class="muted small" style="margin-top:12px">Данные: CoinGecko · обновляются раз в минуту</p>`;

  const listEl = el.querySelector('#list');
  const more = el.querySelector('#more');
  let page = 1;
  let coins = [];
  let searchTimer;
  let query = '';      // текущий поиск ('' = обычный список)
  let gen = 0;         // номер запроса: ответы устаревших запросов игнорируются

  const rowHtml = (c) => `
    <a class="coin-row" href="#/crypto/${encodeURIComponent(c.id)}">
      <span class="rank muted">${c.market_cap_rank ?? ''}</span>
      <img src="${esc(c.image)}" alt="" loading="lazy" width="28" height="28">
      <span class="coin-name"><b>${esc(c.name)}</b><span class="muted small">${esc(c.symbol.toUpperCase())}</span></span>
      ${sparkline(c.sparkline_in_7d?.price)}
      <span class="coin-price"><b>${money(c.current_price)}</b>
        <span class="small ${pctClass(c.price_change_percentage_24h)}">${pct(c.price_change_percentage_24h)}</span></span>
    </a>`;

  const draw = () => {
    listEl.innerHTML = coins.length ? coins.map(rowHtml).join('') : '<p>Ничего не найдено</p>';
  };

  async function loadPage(p, { silent } = {}) {
    const my = ++gen;
    try {
      const data = await api(`/coins/markets?vs_currency=${getCur()}&order=market_cap_desc&per_page=${PER_PAGE}&page=${p}&sparkline=true&price_change_percentage=24h`);
      if (my !== gen || query) return;
      coins = p === 1 ? data : coins.concat(data);
      more.hidden = data.length < PER_PAGE;
      draw();
    } catch (e) {
      if (!silent) toast(e.message);
      if (!coins.length) listEl.innerHTML = `<p>${esc(e.message)}</p>`;
    }
  }

  async function search(q) {
    q = q.toLowerCase();
    const my = ++gen;
    more.hidden = true;
    listEl.innerHTML = '<p>Поиск…</p>';
    try {
      const list = await coinList();
      const score = new Map();
      for (const c of list) {
        const sc = matchScore(c, q);
        if (sc) score.set(c[0], sc);
      }
      // Берём до 250 лучших кандидатов и запрашиваем по ним рыночные данные
      const ids = [...score.entries()].sort((a, b) => b[1] - a[1]).slice(0, 250).map(([id]) => id);
      if (!ids.length) { coins = []; more.hidden = true; return draw(); }
      const data = await api(`/coins/markets?vs_currency=${getCur()}&ids=${ids.join(',')}&per_page=250&sparkline=true&price_change_percentage=24h`);
      if (my !== gen) return;
      data.sort((a, b) =>
        (score.get(b.id) - score.get(a.id)) || ((a.market_cap_rank ?? 1e9) - (b.market_cap_rank ?? 1e9)));
      coins = data.slice(0, 100);
      more.hidden = true;
      draw();
    } catch (e) {
      if (my === gen) { listEl.innerHTML = `<p>${esc(e.message)}</p>`; }
    }
  }

  el.querySelector('#q').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    const q = e.target.value.trim();
    searchTimer = setTimeout(() => {
      if (q === query) return;
      query = q.length >= 2 ? q : '';
      if (query) search(query);
      else { page = 1; loadPage(1); }
    }, 600);
  });

  more.addEventListener('click', async () => {
    more.disabled = true;
    await loadPage(++page);
    more.disabled = false;
  });

  el.querySelector('#cur').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-cur]');
    if (!b) return;
    setCur(b.dataset.cur);
    renderList(el);
  });

  await loadPage(1);

  // Подгружаем следующую страницу, когда доскроллили до низа
  const io = new IntersectionObserver(async ([entry]) => {
    if (!entry.isIntersecting || more.hidden || more.disabled || query) return;
    if (!document.body.contains(more)) return io.disconnect();
    more.click();
  }, { rootMargin: '600px' });
  io.observe(more);

  // Автообновление первой страницы, пока экран открыт и нет поиска
  refreshTimer = setInterval(() => {
    if (!document.body.contains(listEl)) return clearInterval(refreshTimer);
    if (!query && page === 1 && !document.hidden) loadPage(1, { silent: true });
  }, TTL + 1000);
}

// ---------------- Монета ----------------
const RANGES = [
  { key: '1', label: '24ч' },
  { key: '7', label: '7д' },
  { key: '30', label: '1м' },
  { key: '365', label: '1г' },
  { key: 'max', label: 'Всё' },
];

async function renderCoin(el, id) {
  el.innerHTML = `
    <a href="#/crypto" class="back">‹ Все монеты</a>
    <div class="card" id="coin-head"><p>Загрузка…</p></div>
    <div class="card">
      <div class="crypto-head">
        <div class="seg" id="ranges">${RANGES.map((r, i) => `<button data-r="${r.key}" class="${i === 1 ? 'on' : ''}">${r.label}</button>`).join('')}</div>
        ${curSwitch()}
      </div>
      <div id="chart" class="chart"></div>
    </div>
    <div class="card stats" id="stats"></div>
    <p class="muted small">Данные: CoinGecko · график: TradingView Lightweight Charts</p>`;

  const cur = getCur();
  let coin;
  try {
    coin = await api(`/coins/${encodeURIComponent(id)}?localization=false&tickers=false&community_data=false&developer_data=false&sparkline=false`);
  } catch (e) {
    el.querySelector('#coin-head').innerHTML = `<p>${esc(e.message)}</p>`;
    return;
  }
  const m = coin.market_data;
  const ch = m.price_change_percentage_24h_in_currency?.[cur];

  el.querySelector('#coin-head').innerHTML = `
    <div class="coin-title">
      <img src="${esc(coin.image?.large)}" alt="" width="44" height="44">
      <div><h2>${esc(coin.name)} <span class="muted">${esc(coin.symbol.toUpperCase())}</span></h2>
        <span class="muted small">#${coin.market_cap_rank ?? '—'} по капитализации</span></div>
    </div>
    <div class="coin-big">${money(m.current_price?.[cur])}
      <span class="${pctClass(ch)}">${pct(ch)} <span class="muted small">за 24ч</span></span></div>`;

  const stat = (k, v) => `<div><span class="muted small">${k}</span><b>${v}</b></div>`;
  el.querySelector('#stats').innerHTML = `<div class="stats-grid">
    ${stat('Капитализация', big(m.market_cap?.[cur]))}
    ${stat('Объём 24ч', big(m.total_volume?.[cur]))}
    ${stat('Макс. 24ч', money(m.high_24h?.[cur]))}
    ${stat('Мин. 24ч', money(m.low_24h?.[cur]))}
    ${stat('Исторический максимум', money(m.ath?.[cur]))}
    ${stat('От максимума', `<span class="${pctClass(m.ath_change_percentage?.[cur])}">${pct(m.ath_change_percentage?.[cur])}</span>`)}
    ${stat('7 дней', `<span class="${pctClass(m.price_change_percentage_7d)}">${pct(m.price_change_percentage_7d)}</span>`)}
    ${stat('30 дней', `<span class="${pctClass(m.price_change_percentage_30d)}">${pct(m.price_change_percentage_30d)}</span>`)}
    ${stat('В обращении', m.circulating_supply ? Math.round(m.circulating_supply).toLocaleString('ru-RU') : '—')}
    ${stat('Макс. эмиссия', m.max_supply ? Math.round(m.max_supply).toLocaleString('ru-RU') : '∞')}
  </div>`;

  // График
  const { createChart, AreaSeries } = await import('https://esm.sh/lightweight-charts@5.3.0');
  const box = el.querySelector('#chart');
  const css = getComputedStyle(document.documentElement);
  const text = css.getPropertyValue('--muted').trim() || '#999';
  chart = createChart(box, {
    autoSize: true,
    layout: { background: { color: 'transparent' }, textColor: text, attributionLogo: false, fontFamily: '-apple-system, system-ui, sans-serif' },
    grid: { vertLines: { visible: false }, horzLines: { color: 'rgba(255,255,255,0.06)' } },
    rightPriceScale: { borderVisible: false },
    timeScale: { borderVisible: false, timeVisible: true },
    crosshair: { mode: 1 },
    handleScroll: { vertTouchDrag: false },
  });
  const series = chart.addSeries(AreaSeries, {
    lineColor: '#ff3b4e',
    topColor: 'rgba(255, 59, 78, 0.35)',
    bottomColor: 'rgba(255, 59, 78, 0.0)',
    lineWidth: 2,
    priceFormat: { type: 'price', precision: priceDigits(m.current_price?.[cur]), minMove: 10 ** -priceDigits(m.current_price?.[cur]) },
  });

  async function loadRange(days) {
    try {
      const data = await api(`/coins/${encodeURIComponent(id)}/market_chart?vs_currency=${cur}&days=${days}`, days === '1' ? TTL : 5 * 60_000);
      const seen = new Set();
      const pts = [];
      for (const [t, v] of data.prices) {
        const time = Math.floor(t / 1000);
        if (seen.has(time)) continue;
        seen.add(time);
        pts.push({ time, value: v });
      }
      series.setData(pts);
      chart.timeScale().fitContent();
    } catch (e) { toast(e.message); }
  }

  el.querySelector('#ranges').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-r]');
    if (!b) return;
    el.querySelectorAll('#ranges button').forEach((x) => x.classList.toggle('on', x === b));
    loadRange(b.dataset.r);
  });
  el.querySelector('#cur').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-cur]');
    if (!b) return;
    setCur(b.dataset.cur);
    chart?.remove();
    chart = null;
    renderCoin(el, id);
  });

  await loadRange('7');
}

function priceDigits(p) {
  if (!p) return 2;
  if (p >= 1) return 2;
  if (p >= 0.01) return 4;
  return 8;
}
