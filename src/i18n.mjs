// Customer-facing texts of the bot / server in three languages. `tr(lang)` always returns a full table:
// a missing key falls back to Uzbek, so a forgotten translation never prints "undefined".
// Base tables (uz/en/ru.mjs) + two section tables merged on top: shop_core.mjs (server messages) and shop_bot.mjs (bot UI).
import uz from './i18n/uz.mjs';
import en from './i18n/en.mjs';
import ru from './i18n/ru.mjs';
import shopCore from './i18n/shop_core.mjs';
import shopBot from './i18n/shop_bot.mjs';
import ttsText from './i18n/tts.mjs';

export const LANGS = ['uz', 'en', 'ru'];
const base = { uz, en, ru };
export const TABLES = Object.fromEntries(LANGS.map((l) => [l, { ...base[l], ...(shopCore[l] || {}), ...(shopBot[l] || {}), ...(ttsText[l] || {}) }]));
export const isLang = (l) => LANGS.includes(l);
// Telegram's language_code ("ru", "en-US", "uz") -> our language; unknown -> Uzbek
export const fromTelegram = (code) => { const c = String(code || '').slice(0, 2).toLowerCase(); return isLang(c) ? c : 'uz'; };

const cache = {};
export function tr(lang) {
  const key = isLang(lang) ? lang : 'uz';
  return (cache[key] ||= new Proxy(TABLES[key], { get: (t, k) => (k in t ? t[k] : TABLES.uz[k]) }));
}
