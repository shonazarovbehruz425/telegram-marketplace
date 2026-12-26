// Fish Audio expressive cues (S2 / S3 models): an English word or short phrase in square brackets, placed where it should be heard -
//   "[happy] Salom! [laughing] Ha-ha", "[whispering] Bu sir.", "[break]" ... (https://docs.fish.audio/developer-guide/core-features/emotions)
// Fish also accepts free-form English ("[whispering nervously]") and paired scoped tags (<whisper>...</whisper>).
// This is the curated list customers see (bot + Mini App), with their names in uz / en / ru. The value sent to Fish is always `tag`.
// Cues are not read aloud: they are not counted as characters (billing, limits) - see speakableChars().

export const TAG_GROUPS = [
  { id: 'emo', emoji: '🎭', name: { uz: 'Hissiyot', en: 'Emotion', ru: 'Эмоция' }, tags: [
    ['happy', '😊', 'Xursand', 'Happy', 'Радостно'],
    ['excited', '🤩', 'Hayajonli', 'Excited', 'Восторженно'],
    ['sad', '😢', "G'amgin", 'Sad', 'Грустно'],
    ['angry', '😠', 'Jahldor', 'Angry', 'Сердито'],
    ['calm', '😌', 'Xotirjam', 'Calm', 'Спокойно'],
    ['surprised', '😮', 'Hayron', 'Surprised', 'Удивлённо'],
    ['scared', '😨', "Qo'rqqan", 'Scared', 'Испуганно'],
    ['nervous', '😬', 'Hayajonlangan', 'Nervous', 'Нервно'],
    ['confident', '💪', 'Ishonchli', 'Confident', 'Уверенно'],
    ['proud', '😎', 'Faxrli', 'Proud', 'Гордо'],
    ['grateful', '🙏', 'Minnatdor', 'Grateful', 'Благодарно'],
    ['curious', '🧐', 'Qiziqqan', 'Curious', 'С любопытством'],
    ['sarcastic', '😏', 'Kinoyali', 'Sarcastic', 'Саркастично'],
    ['worried', '😟', 'Xavotirli', 'Worried', 'Обеспокоенно'],
    ['moved', '🥹', "Ta'sirlangan", 'Moved', 'Растроганно'],
    ['empathetic', '🤗', 'Hamdard', 'Empathetic', 'С сочувствием'],
    ['disappointed', '😞', 'Hafsalasi pir', 'Disappointed', 'Разочарованно'],
    ['hopeful', '🌤️', 'Umidli', 'Hopeful', 'С надеждой'],
    ['nostalgic', '🕰️', "Sog'inch bilan", 'Nostalgic', 'Ностальгически'],
    ['determined', '🔥', 'Qat\'iyatli', 'Determined', 'Решительно'],
  ] },
  { id: 'tone', emoji: '🎚️', name: { uz: 'Ohang', en: 'Tone', ru: 'Тон' }, tags: [
    ['whispering', '🤫', 'Pichirlab', 'Whisper', 'Шёпотом'],
    ['shouting', '📢', 'Baqirib', 'Shout', 'Крича'],
    ['soft tone', '🕊️', 'Yumshoq', 'Soft', 'Мягко'],
    ['in a hurry tone', '⚡', 'Shoshib', 'Hurried', 'Торопливо'],
    ['emphasis', '❗', "Urg'u", 'Emphasis', 'С ударением'],
    ['screaming', '😱', 'Qichqirib', 'Scream', 'Вопль'],
  ] },
  { id: 'sound', emoji: '🔊', name: { uz: 'Tovush', en: 'Sound', ru: 'Звук' }, tags: [
    ['laughing', '😂', 'Kulish', 'Laugh', 'Смех'],
    ['chuckling', '🤭', 'Jilmayib kulish', 'Chuckle', 'Смешок'],
    ['sighing', '😮‍💨', "Xo'rsinish", 'Sigh', 'Вздох'],
    ['crying loudly', '😭', "Yig'lash", 'Cry', 'Плач'],
    ['sobbing', '🥲', 'Hiqillash', 'Sob', 'Всхлип'],
    ['gasping', '😲', 'Nafas olish (hayrat)', 'Gasp', 'Ах!'],
    ['panting', '🥵', 'Hansirash', 'Pant', 'Одышка'],
    ['yawning', '🥱', 'Esnash', 'Yawn', 'Зевок'],
    ['clear throat', '🗣️', "Tomoq qirish", 'Clear throat', 'Покашливание'],
    ['audience laughing', '👏', 'Tomoshabinlar kulgisi', 'Audience laughs', 'Смех зала'],
  ] },
  { id: 'pause', emoji: '⏸️', name: { uz: 'Pauza', en: 'Pause', ru: 'Пауза' }, tags: [
    ['break', '⏸️', 'Qisqa pauza', 'Short pause', 'Пауза'],
    ['long-break', '⏯️', 'Uzun pauza', 'Long pause', 'Длинная пауза'],
  ] },
];
const LI = { uz: 2, en: 3, ru: 4 };
// the list for one language: [{ id, emoji, name, tags: [{ tag, emoji, label }] }]
export function tagCatalog(lang = 'uz') {
  const i = LI[lang] || 2;
  return TAG_GROUPS.map((g) => ({ id: g.id, emoji: g.emoji, name: g.name[lang] || g.name.uz, tags: g.tags.map((t) => ({ tag: t[0], emoji: t[1], label: t[i] })) }));
}

// a cue = "[...]" up to 48 characters without line breaks / nested brackets, or a paired scoped tag Fish knows
export const CUE_RE = /\[[^\[\]\n]{1,48}\]|<\/?(?:whisper|emphasis|soft|fast|slow|stress|forceful)>/gi;
// the characters a customer pays for / that count against the limits: what is actually read aloud
export const stripCues = (s) => String(s ?? '').replace(CUE_RE, ' ').replace(/[ \t]{2,}/g, ' ');
export const speakableChars = (s) => [...stripCues(s).replace(/\s+/g, ' ').trim()].length;
export const cueCount = (s) => (String(s ?? '').match(CUE_RE) || []).length;
