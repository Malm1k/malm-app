// Курсы валют.
//  • НБУ — официальный курс гривны ко всем валютам (bank.gov.ua, без ключа, CORS разрешён). Кэш 1 час.
//  • Monobank — курс покупки/продажи (наличный/карточный рынок) для USD и EUR. Лимит API строгий
//    (не чаще раза в 5 минут), поэтому кэш 5 минут в localStorage.
const NBU_URL = 'https://bank.gov.ua/NBUStatService/v1/statdirectory/exchangenew?json';
const MONO_URL = 'https://api.monobank.ua/bank/currency';

function cached(key, ttl) {
  try {
    const c = JSON.parse(localStorage.getItem(key) || 'null');
    if (c && Date.now() - c.t < ttl) return c.data;
  } catch { /* нет кэша */ }
  return null;
}
function stale(key) {
  try { return JSON.parse(localStorage.getItem(key) || 'null')?.data ?? null; } catch { return null; }
}
function save(key, data) {
  try { localStorage.setItem(key, JSON.stringify({ t: Date.now(), data })); } catch { /* мало места */ }
}

// Дата по Киеву: '20261202'
const kyivDate = (d = new Date()) => new Intl.DateTimeFormat('sv', { timeZone: 'Europe/Kyiv' }).format(d).replace(/-/g, '');

async function nbuFetch(url, key) {
  const hit = cached(key, 3600e3);
  if (hit) return hit;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(res.status);
    const raw = await res.json();
    const data = raw
      .filter((r) => r.cc && r.rate)
      .map((r) => ({ cc: r.cc, name: r.txt, rate: r.rate, date: r.exchangedate }));
    if (!data.length) throw new Error('пусто');
    save(key, data);
    return data;
  } catch (e) {
    const old = stale(key);
    if (old) return old;
    throw new Error('Не удалось получить курс НБУ');
  }
}

// Курс НБУ на СЕГОДНЯ (по Киеву).
// [{ cc: 'USD', name: 'Долар США', rate: 41.5, date: '02.12.2026' }, ...] — гривен за 1 единицу.
// Важно: без даты НБУ после ~15:30 отдаёт уже завтрашний курс — поэтому дату передаём явно.
export function nbuRates() {
  const d = kyivDate();
  return nbuFetch(`${NBU_URL}&date=${d}`, `malm.nbu.${d}`);
}

// Курс НБУ на завтра, если банк его уже объявил (обычно после обеда), иначе null
export async function nbuTomorrow() {
  try {
    const latest = await nbuFetch(NBU_URL, 'malm.nbu.latest');
    const [dd, mm, yyyy] = (latest[0]?.date || '').split('.');
    return `${yyyy}${mm}${dd}` > kyivDate() ? latest : null;
  } catch { return null; }
}

// { USD: { buy, sell }, EUR: { buy, sell } }
export async function monoRates() {
  const hit = cached('malm.mono', 5 * 60e3);
  if (hit) return hit;
  try {
    const res = await fetch(MONO_URL);
    if (!res.ok) throw new Error(res.status);
    const raw = await res.json();
    const pick = (code) => raw.find((r) => r.currencyCodeA === code && r.currencyCodeB === 980);
    const usd = pick(840), eur = pick(978);
    const data = {
      USD: usd && { buy: usd.rateBuy, sell: usd.rateSell },
      EUR: eur && { buy: eur.rateBuy, sell: eur.rateSell },
    };
    save('malm.mono', data);
    return data;
  } catch {
    return stale('malm.mono'); // Monobank часто отвечает 429 — показываем последнее известное
  }
}

// Названия на русском для популярных валют (остальные — как у НБУ, по-украински)
export const RU_NAMES = {
  UAH: 'Гривна', USD: 'Доллар США', EUR: 'Евро', PLN: 'Польский злотый', GBP: 'Фунт стерлингов',
  CHF: 'Швейцарский франк', CZK: 'Чешская крона', CAD: 'Канадский доллар', JPY: 'Японская иена',
  CNY: 'Китайский юань', TRY: 'Турецкая лира', AED: 'Дирхам ОАЭ', GEL: 'Грузинский лари',
  MDL: 'Молдавский лей', HUF: 'Форинт', RON: 'Румынский лей', SEK: 'Шведская крона',
  NOK: 'Норвежская крона', DKK: 'Датская крона', AUD: 'Австралийский доллар', ILS: 'Шекель',
  KZT: 'Тенге', XAU: 'Золото (унция)', XAG: 'Серебро (унция)',
};

export const FLAGS = {
  UAH: '🇺🇦', USD: '🇺🇸', EUR: '🇪🇺', PLN: '🇵🇱', GBP: '🇬🇧', CHF: '🇨🇭', CZK: '🇨🇿', CAD: '🇨🇦', JPY: '🇯🇵',
  CNY: '🇨🇳', TRY: '🇹🇷', AED: '🇦🇪', GEL: '🇬🇪', MDL: '🇲🇩', HUF: '🇭🇺', RON: '🇷🇴', SEK: '🇸🇪', NOK: '🇳🇴',
  DKK: '🇩🇰', AUD: '🇦🇺', ILS: '🇮🇱', KZT: '🇰🇿', XAU: '🥇', XAG: '🥈',
};

export function fmtRate(v, digits = 2) {
  if (v == null || Number.isNaN(v)) return '—';
  return v.toLocaleString('ru-RU', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

// Флаг картинкой (Windows не рисует emoji-флаги — показывает буквы «US», «EU»)
const NO_FLAG = { XAU: 'Au', XAG: 'Ag', XPT: 'Pt', XPD: 'Pd', XDR: 'SDR' };
export function flagImg(cc) {
  if (NO_FLAG[cc]) return `<span class="flag flag-txt">${NO_FLAG[cc]}</span>`;
  const code = cc === 'EUR' ? 'eu' : cc.slice(0, 2).toLowerCase();
  return `<img class="flag" src="https://flagcdn.com/w40/${code}.png" alt="" loading="lazy" onerror="this.outerHTML='<span class=&quot;flag flag-txt&quot;>${cc.slice(0, 2)}</span>'">`;
}
