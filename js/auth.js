// Вход в аккаунт (Supabase Auth, почта + пароль). Данные AirDrop и настройки тревог привязаны к аккаунту.
import { getDb } from './db.js';
import { esc, toast } from './ui.js';

export async function getUser() {
  const db = await getDb();
  if (!db) return null;
  const { data } = await db.auth.getSession();
  return data.session?.user ?? null;
}

export async function signOut() {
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
}
