// Вход в аккаунт (Supabase Auth, почта + пароль). Данные AirDrop и настройки тревог привязаны к аккаунту.
import { getDb } from './db.js';
import { esc, toast } from './ui.js';

// Без сети сессия может не обновиться — тогда работаем под последним известным пользователем
const USER_KEY = 'malm.lastUser';
export async function getUser() {
  let user = null;
  try {
    const db = await getDb();
    if (!db) return null;
    const { data } = await db.auth.getSession();
    user = data.session?.user ?? null;
  } catch { /* нет сети и библиотеки ещё нет в кэше */ }
  try {
    if (user) localStorage.setItem(USER_KEY, JSON.stringify({ id: user.id, email: user.email }));
    else if (!navigator.onLine) return JSON.parse(localStorage.getItem(USER_KEY) || 'null');
  } catch { /* приватный режим */ }
  return user;
}

export async function signOut() {
  try { localStorage.removeItem(USER_KEY); localStorage.removeItem('malm.outbox'); } catch { /* */ }
  const db = await getDb();
  await db?.auth.signOut();
}

// Рисует карточку входа. onDone вызывается после успешного входа.
export function renderLogin(el, onDone, title = 'Вход в MALM') {
  el.innerHTML = `
    <div class="card">
      <h2>${esc(title)}</h2>
      <p>Один аккаунт на всех твоих устройствах — так данные синхронизируются.</p>
      <form id="login-form" class="stack" style="margin-top:16px">
        <input type="email" name="email" placeholder="Почта" autocomplete="email" required>
        <input type="password" name="password" placeholder="Пароль (мин. 6 символов)" autocomplete="current-password" minlength="6" required>
        <div class="btn-row">
          <button type="submit">Войти</button>
          <button type="button" class="secondary" id="signup">Создать аккаунт</button>
        </div>
        <button type="button" class="link-btn" id="forgot">Забыли пароль?</button>
      </form>
    </div>`;

  const form = el.querySelector('#login-form');
  const creds = () => ({ email: form.email.value.trim(), password: form.password.value });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const db = await getDb();
    const { error } = await db.auth.signInWithPassword(creds());
    if (error) return toast(error.message.includes('Email not confirmed') ? 'Сначала подтверди почту по ссылке из письма' : 'Неверная почта или пароль');
    onDone();
  });

  el.querySelector('#signup').addEventListener('click', async () => {
    if (!form.reportValidity()) return;
    const db = await getDb();
    const { data, error } = await db.auth.signUp({
      ...creds(),
      options: { emailRedirectTo: location.origin + location.pathname },
    });
    if (error) return toast(error.message);
    if (data.session) return onDone();
    toast('Готово! Подтверди почту по ссылке из письма и войди');
  });

  el.querySelector('#forgot').addEventListener('click', async () => {
    const email = form.email.value.trim();
    if (!email || !form.email.checkValidity()) {
      form.email.focus();
      return toast('Впиши почту, на которую зарегистрирован аккаунт');
    }
    const db = await getDb();
    const { error } = await db.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
    if (error) return toast(error.message.includes('rate') ? 'Слишком много писем — попробуй через час' : error.message);
    toast('Письмо отправлено — открой ссылку из него');
  });
}

// Возврат по ссылке из письма (подтверждение почты или сброс пароля).
// Supabase кладёт токены в адрес после «#», клиент сам их считывает при запуске.
export async function handleAuthRedirect() {
  const hash = location.hash;
  const pkce = new URLSearchParams(location.search).has('code');   // на случай PKCE-ссылок (?code=…)
  if (!pkce && !/access_token=|error_description=|type=recovery/.test(hash)) return;
  const params = new URLSearchParams(hash.replace(/^#\/?/, ''));
  const db = await getDb();
  await db.auth.getSession();   // дождаться, пока клиент разберёт токены из адреса
  history.replaceState(null, '', location.pathname + '#/home');
  if (pkce) { toast('Вход по ссылке выполнен'); return; }
  if (params.get('error_description')) {
    toast('Ссылка устарела или уже использована — запроси новую');
    return;
  }
  if (params.get('type') === 'recovery') openNewPassword();
  else if (params.get('type') === 'signup') toast('Почта подтверждена ✓');
}

function openNewPassword() {
  const wrap = document.createElement('div');
  wrap.className = 'sheet-backdrop';
  wrap.innerHTML = `
    <div class="sheet glass" role="dialog" aria-label="Новый пароль">
      <div class="sheet-grip"></div>
      <div class="sheet-head"><h2>Новый пароль</h2></div>
      <form class="stack" id="np-form">
        <input type="password" name="p1" placeholder="Новый пароль (мин. 6 символов)" minlength="6" autocomplete="new-password" required>
        <input type="password" name="p2" placeholder="Повтори пароль" minlength="6" autocomplete="new-password" required>
        <button type="submit">Сохранить пароль</button>
      </form>
    </div>`;
  document.body.appendChild(wrap);
  requestAnimationFrame(() => wrap.classList.add('open'));
  const f = wrap.querySelector('#np-form');
  f.p1.focus();
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (f.p1.value !== f.p2.value) return toast('Пароли не совпадают');
    const db = await getDb();
    const { error } = await db.auth.updateUser({ password: f.p1.value });
    if (error) return toast(error.message);
    toast('Пароль изменён ✓');
    wrap.classList.remove('open');
    setTimeout(() => { wrap.remove(); location.reload(); }, 300);
  });
}
