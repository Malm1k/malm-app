// Установка приложения: на iPhone/iPad — инструкция, на ПК (Chrome/Edge) — кнопка.
let deferredPrompt = null;

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredPrompt = e;
  window.dispatchEvent(new Event('malm:installable'));
});

export function isStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
}

export function canPromptInstall() {
  return Boolean(deferredPrompt);
}

export async function promptInstall() {
  if (!deferredPrompt) return false;
  deferredPrompt.prompt();
  const { outcome } = await deferredPrompt.userChoice;
  deferredPrompt = null;
  return outcome === 'accepted';
}

// Подсказка под конкретное устройство/браузер.
export function installHint() {
  const ua = navigator.userAgent;
  const isIOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isMac = /Macintosh/.test(ua) && !isIOS;
  const isSafari = /Safari/.test(ua) && !/Chrome|Chromium|Edg|OPR/.test(ua);

  if (isIOS) return 'Safari → «Поделиться» → «На экран Домой».';
  if (isMac && isSafari) return 'Safari → меню «Файл» → «Добавить в Dock». Появится иконка в Dock и в Launchpad.';
  return 'Chrome или Edge → значок установки справа в адресной строке (или меню ⋮ → «Установить MALM»). Появится ярлык на рабочем столе и в меню «Пуск»/Launchpad.';
}
