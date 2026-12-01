import { readFileSync } from 'node:fs';
const locales = ['zh-CN', 'zh-HK', 'en', 'ru'];
const flatten = (object, prefix = '') => Object.entries(object).flatMap(([key, value]) => typeof value === 'object' && value !== null ? flatten(value, prefix + key + '.') : [prefix + key]).sort();
const read = locale => JSON.parse(readFileSync(new URL('../src/i18n/locales/' + locale + '/common.json', import.meta.url), 'utf8'));
// Russian needs the extra plural categories few/many next to every _one/_other pair; nothing else may differ.
const normalise = keys => keys.filter(key => !/_(few|many)$/.test(key));
const keys = locales.map(locale => flatten(read(locale)));
if (keys.some(value => JSON.stringify(normalise(value)) !== JSON.stringify(normalise(keys[0])))) { console.error('Locale key sets differ'); process.exit(1); }
const ru = keys[locales.indexOf('ru')];
for (const key of ru.filter(key => key.endsWith('_one'))) {
  for (const form of ['_few', '_many']) if (!ru.includes(key.replace(/_one$/, form))) { console.error('Missing Russian plural ' + key.replace(/_one$/, form)); process.exit(1); }
}
const placeholders = value => (String(value).match(/\{\{\s*[\w.]+\s*\}\}/g) ?? []).sort().join();
const pick = (object, path) => path.split('.').reduce((value, part) => value?.[part], object);
const english = read('en');
for (const locale of locales) {
  const data = read(locale);
  for (const key of normalise(keys[0])) {
    if (placeholders(pick(data, key)) !== placeholders(pick(english, key))) { console.error('Placeholder mismatch in ' + locale + ': ' + key); process.exit(1); }
  }
}
console.log('Locale keys match');
