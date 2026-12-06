// Виджет курсов на главной: USD и EUR (НБУ + покупка/продажа Monobank).
// По нажатию открывается панель: курсы всех валют НБУ с поиском и валютный калькулятор.
import { icon } from './icons.js';
import { nbuRates, nbuTomorrow, monoRates, RU_NAMES, fmtRate, flagImg } from './rates.js';
import { esc } from './ui.js';

const POPULAR = ['USD', 'EUR', 'PLN', 'GBP', 'CHF', 'CZK', 'CAD', 'TRY'];

// «На завтра: $ 45,30 ↑ · € 49,02 ↓» — когда НБУ уже объявил курс на следующий день
function tomorrowNote(by, next) {
  if (!next) return '';
  const nb = Object.fromEntries(next.map((r) => [r.cc, r]));
  const part = (cc, sign) => {
    const a = by[cc]?.rate, b = nb[cc]?.rate;
    if (!a || !b) return '';
    const arrow = b > a + 0.0049 ? '<span class="up">↑</span>' : b < a - 0.0049 ? '<span class="down">↓</span>' : '';
    return `${sign} ${fmtRate(b)}${arrow}`;
  };
  // НБУ в пятницу публикует курс сразу на понедельник (на выходные действует пятничный),
  // поэтому «на завтра» пишем только если следующий курс и правда на завтра.
  const [dd, mm, yyyy] = next[0].date.split('.').map(Number);
  const nextDay = Date.UTC(yyyy, mm - 1, dd);
  const [ty, tm, td] = new Intl.DateTimeFormat('sv', { timeZone: 'Europe/Kyiv' }).format(new Date()).split('-').map(Number);
  const days = Math.round((nextDay - Date.UTC(ty, tm - 1, td)) / 86400e3);
  const wd = new Date(nextDay).toLocaleDateString('ru-RU', { weekday: 'long', timeZone: 'UTC' });
  const when = days === 1 ? `на завтра, ${next[0].date.slice(0, 5)}` : `с ${wd === 'вторник' ? 'вторника' : wd.replace(/а$/, 'ы').replace(/ье$/, 'ья').replace(/к$/, 'ка').replace(/г$/, 'га')}, ${next[0].date.slice(0, 5)}`;
  return `<br>НБУ ${when}: ${[part('USD', '$'), part('EUR', '€')].filter(Boolean).join(' · ')}`;
}

export async function renderCurrencyWidget(box) {
  box.innerHTML = `<div class="fx-widget"><div class="fx-cell muted">Курс валют…</div></div>`;
  let nbu, mono, next;
  try {
    [nbu, mono, next] = await Promise.all([nbuRates(), monoRates(), nbuTomorrow()]);
  } catch (e) {
    box.innerHTML = `<div class="fx-widget"><div class="fx-cell muted">${esc(e.message)}</div></div>`;
    return;
  }
  const by = Object.fromEntries(nbu.map((r) => [r.cc, r]));
  const cell = (cc) => {
    const m = mono?.[cc];
    return `<div class="fx-cell">
      <div class="fx-cc">${flagImg(cc)}${cc}</div>
      <div class="fx-main">${fmtRate(by[cc]?.rate)} <span class="muted small">₴</span></div>
      <div class="muted small">${m ? `${fmtRate(m.buy)} / ${fmtRate(m.sell)}` : 'НБУ'}</div>
    </div>`;
  };
  box.innerHTML = `
    <button class="fx-widget glass" type="button" aria-label="Курсы валют и калькулятор">
      ${cell('USD')}${cell('EUR')}
      <div class="fx-more">${icon('chevron')}</div>
    </button>
    <div class="muted small fx-note">НБУ сегодня${[0, 6].includes(new Date().getDay()) ? ' (курс пятницы действует до понедельника)' : `, ${esc(by.USD?.date || '')}`}${mono ? ' · покупка / продажа: Monobank' : ''}${tomorrowNote(by, next)}</div>`;
  box.querySelector('.fx-widget').addEventListener('click', () => openSheet(nbu, mono));
}

function openSheet(nbu, mono) {
  const rates = [{ cc: 'UAH', name: 'Гривна', rate: 1 }, ...nbu];
  const by = Object.fromEntries(rates.map((r) => [r.cc, r]));
  const name = (cc) => RU_NAMES[cc] || by[cc]?.name || cc;
  const state = loadCalc();

  const sheet = document.createElement('div');
  sheet.className = 'sheet-backdrop';
  sheet.innerHTML = `
    <div class="sheet glass" role="dialog" aria-label="Курсы валют">
      <div class="sheet-grip"></div>
      <div class="sheet-head"><h2>Курсы и калькулятор</h2><button class="icon-btn" data-close aria-label="Закрыть">${icon('x')}</button></div>

      <div class="card calc">
        <div class="calc-row">
          <input type="text" inputmode="decimal" id="amt" value="${esc(state.amount)}" aria-label="Сумма">
          <select id="from">${opts(state.from)}</select>
        </div>
        <button class="icon-btn calc-swap" id="swap" aria-label="Поменять местами">${icon('updown')}</button>
        <div class="calc-row">
          <div class="calc-out" id="out">—</div>
          <select id="to">${opts(state.to)}</select>
        </div>
        <div class="muted small" id="calc-rate"></div>
      </div>

      <input type="search" id="fx-q" placeholder="Поиск валюты: доллар, PLN, злотый…" autocomplete="off">
      <div class="card fx-list" id="fx-list"></div>
      <p class="muted small">Официальный курс НБУ на ${esc(nbu[0]?.date || '')}. Банки и обменники продают по своему курсу.</p>
    </div>`;
  document.body.appendChild(sheet);
  document.body.style.overflow = 'hidden';
  requestAnimationFrame(() => sheet.classList.add('open'));

  function opts(sel) {
    const order = ['UAH', ...POPULAR, ...rates.map((r) => r.cc).filter((c) => c !== 'UAH' && !POPULAR.includes(c)).sort()];
    return order.map((cc) => `<option value="${cc}" ${cc === sel ? 'selected' : ''}>${cc} — ${esc(name(cc))}</option>`).join('');
  }

  const $ = (s) => sheet.querySelector(s);
  function calc() {
    const amount = parseFloat(String($('#amt').value).replace(/\s/g, '').replace(',', '.'));
    const from = $('#from').value, to = $('#to').value;
    saveCalc({ amount: $('#amt').value, from, to });
    const rate = by[from].rate / by[to].rate;  // сколько «to» за 1 «from»
    $('#out').textContent = Number.isFinite(amount) ? fmtRate(amount * rate, amount * rate < 1 ? 4 : 2) : '—';
    $('#calc-rate').textContent = `1 ${from} = ${fmtRate(rate, rate < 1 ? 4 : 2)} ${to}`;
  }

  function drawList(q = '') {
    q = q.trim().toLowerCase();
    const list = rates.filter((r) => r.cc !== 'UAH').filter((r) =>
      !q || r.cc.toLowerCase().includes(q) || name(r.cc).toLowerCase().includes(q) || (r.name || '').toLowerCase().includes(q));
    list.sort((a, b) => {
      const ia = POPULAR.indexOf(a.cc), ib = POPULAR.indexOf(b.cc);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.cc.localeCompare(b.cc);
    });
    $('#fx-list').innerHTML = list.length ? list.map((r) => {
      const m = mono?.[r.cc];
      return `<button class="fx-row" data-cc="${r.cc}">
        <span class="fx-flag">${flagImg(r.cc)}</span>
        <span class="coin-name"><b>${r.cc}</b><span class="muted small">${esc(name(r.cc))}</span></span>
        <span class="coin-price"><b>${fmtRate(r.rate, r.rate < 1 ? 4 : 2)} ₴</b>${m ? `<span class="muted small">${fmtRate(m.buy)} / ${fmtRate(m.sell)}</span>` : ''}</span>
      </button>`;
    }).join('') : '<p class="muted">Ничего не найдено</p>';
  }

  $('#amt').addEventListener('input', calc);
  $('#from').addEventListener('change', calc);
  $('#to').addEventListener('change', calc);
  $('#swap').addEventListener('click', () => {
    const f = $('#from').value;
    $('#from').value = $('#to').value;
    $('#to').value = f;
    calc();
  });
  $('#fx-q').addEventListener('input', (e) => drawList(e.target.value));
  // Нажатие на валюту — подставить её в калькулятор
  $('#fx-list').addEventListener('click', (e) => {
    const b = e.target.closest('[data-cc]');
    if (!b) return;
    $('#from').value = b.dataset.cc;
    $('#to').value = 'UAH';
    calc();
    sheet.querySelector('.sheet').scrollTo({ top: 0, behavior: 'smooth' });
  });

  const close = () => {
    sheet.classList.remove('open');
    document.body.style.overflow = '';
    setTimeout(() => sheet.remove(), 250);
    window.removeEventListener('hashchange', close);
  };
  sheet.addEventListener('click', (e) => { if (e.target === sheet || e.target.closest('[data-close]')) close(); });
  window.addEventListener('hashchange', close);

  calc();
  drawList();
}

function loadCalc() {
  try { return { amount: '100', from: 'USD', to: 'UAH', ...JSON.parse(localStorage.getItem('malm.calc') || '{}') }; }
  catch { return { amount: '100', from: 'USD', to: 'UAH' }; }
}
function saveCalc(s) {
  try { localStorage.setItem('malm.calc', JSON.stringify(s)); } catch { /* приватный режим */ }
}
