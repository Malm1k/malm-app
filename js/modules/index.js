// Реестр разделов приложения.
// Чтобы добавить новый раздел:
//   1) создать файл js/modules/<имя>.js по образцу home.js
//   2) импортировать его здесь и добавить в массив modules
//   3) добавить путь к файлу в список ASSETS в sw.js
// Первый элемент массива — стартовый экран.
import home from './home.js';
import reminders from './reminders.js';
import war from './war.js';
import crypto from './crypto.js';
import drop from './malmdrop.js';
import settings from './settings.js';

export const modules = [home, reminders, war, crypto, drop, settings];
