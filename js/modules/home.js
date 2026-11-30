// Главный экран. Образец модуля: { id, title, icon, render(el) }.
export default {
  id: 'home',
  title: 'Главная',
  icon: '⌂',
  render(el) {
    const hour = new Date().getHours();
    const greet = hour < 6 ? 'Доброй ночи' : hour < 12 ? 'Доброе утро' : hour < 18 ? 'Добрый день' : 'Добрый вечер';

    el.innerHTML = `
      <div class="card">
        <h2>${greet} 👋</h2>
        <p>MALM запущен. Здесь будут появляться разделы приложения.</p>
      </div>
      <div class="card">
        <h2>Что дальше</h2>
        <p>Каждая новая функция — отдельный модуль в <code>js/modules/</code>.
        Опиши нейросети, что нужно, — она добавит раздел и он появится внизу.</p>
      </div>
    `;
  },
};
