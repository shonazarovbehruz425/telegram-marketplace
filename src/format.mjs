// Video "format" of a plugin: what kind of videos it makes (long-form, shorts/vertical, or both) + readable aspect ratio.
export const FORMATS = ['long', 'shorts', 'adaptive'];
export const FORMAT_LABEL = { long: 'Long video', shorts: 'Shorts', adaptive: 'Moslashuvchan' };

const KNOWN = [[0.5625, '9:16'], [0.75, '3:4'], [0.8, '4:5'], [1, '1:1'], [1.3333, '4:3'], [1.7778, '16:9'], [2.3333, '21:9']];
// 0.563 -> "9:16", 1.333 -> "4:3", unknown -> ""
export function aspectLabel(a) {
  a = Number(a);
  if (!(a > 0)) return '';
  let best = KNOWN[0];
  for (const k of KNOWN) if (Math.abs(k[0] - a) < Math.abs(best[0] - a)) best = k;
  return Math.abs(best[0] - a) / best[0] < 0.06 ? best[1] : a.toFixed(2);
}
// fallback when a product has no stored format: vertical -> shorts, wide -> long, otherwise adaptive
export const guessFormat = (aspect) => (aspect > 0 && aspect < 1 ? 'shorts' : aspect >= 1.2 ? 'long' : 'adaptive');
