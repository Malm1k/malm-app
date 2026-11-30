// Доступ к базе данных (Supabase). Подключается лениво, только если заполнен config.js.
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

let clientPromise = null;

export function isDbConfigured() {
  return Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
}

// Возвращает клиент Supabase или null, если база не настроена.
export async function getDb() {
  if (!isDbConfigured()) return null;
  if (!clientPromise) {
    clientPromise = import('https://esm.sh/@supabase/supabase-js@2').then(({ createClient }) =>
      createClient(SUPABASE_URL, SUPABASE_ANON_KEY)
    );
  }
  return clientPromise;
}

export async function dbStatus() {
  if (!isDbConfigured()) return { ok: false, label: 'не подключена' };
  try {
    await getDb();
    return { ok: true, label: 'подключена' };
  } catch {
    return { ok: false, label: 'ошибка' };
  }
}
