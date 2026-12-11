import LT from './lt.js';

let lang = 'en';
export function setLang(l) { lang = l === 'lt' ? 'lt' : 'en'; }
export function getLang() { return lang; }
export function t(s) {
  if (lang !== 'lt') return s;
  return LT[s] ?? s;
}
