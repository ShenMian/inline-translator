// Unit checks for language detection: Latin languages must not be conflated with English.
import { detectLang, dirForLang, isSameLang, langFamily, pageLang } from '../src/lib/lang.ts';

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) {
    pass++;
    console.log(`PASS  ${name}  ${detail}`);
  } else {
    fail++;
    console.log(`FAIL  ${name}  ${detail}`);
  }
}

const en = 'The quick brown fox jumps over the lazy dog. This is a sample English sentence with several common words.';
const fr = 'Le petit prince est un livre célèbre. La vie est belle et nous allons dans le jardin pour voir les fleurs.';
const de = 'Der schnelle Fuchs springt über den faulen Hund. Dies ist ein deutscher Satz mit vielen häufigen Wörtern und der die das.';
const es = 'El rápido zorro salta sobre el perro perezoso. Esta es una oración en español con muchas palabras comunes y que para.';
const vi = 'Đây là một câu tiếng Việt với nhiều từ phổ biến và các từ thường gặp trong văn bản của người dân.';
const id = 'Ini adalah kalimat bahasa Indonesia dengan banyak kata umum yang sering muncul dalam teks untuk saya dan anda.';

check('English detected as en', detectLang(en) === 'en', detectLang(en));
check('French detected as fr', detectLang(fr) === 'fr', detectLang(fr));
check('German detected as de', detectLang(de) === 'de', detectLang(de));
check('Spanish detected as es', detectLang(es) === 'es', detectLang(es));
check('Vietnamese detected as vi', detectLang(vi) === 'vi', detectLang(vi));
check('Indonesian detected as id', detectLang(id) === 'id', detectLang(id));
// Vietnamese diacritics (à â ê ô) must not be mistaken for French; Indonesian must not be Italian.
check('Vietnamese not conflated with French', detectLang(vi) !== 'fr', detectLang(vi));
check('Indonesian not conflated with Italian', detectLang(id) !== 'it', detectLang(id));

check('French not skipped for English target', !isSameLang(fr, 'en'));
check('German not skipped for English target', !isSameLang(de, 'en'));
check('Spanish not skipped for English target', !isSameLang(es, 'en'));
check('English skipped for English target', isSameLang(en, 'en'));
check('Vietnamese skipped for vi target', isSameLang(vi, 'vi'));
check('Indonesian skipped for id target', isSameLang(id, 'id'));
check('Vietnamese not skipped for en target', !isSameLang(vi, 'en'));
check('Indonesian not skipped for en target', !isSameLang(id, 'en'));
check('English not skipped for Chinese target', !isSameLang(en, 'zh-CN'));
check('Chinese skipped for Chinese target', isSameLang('这是一个中文句子，用来测试语言检测功能。', 'zh-CN'));
check('Traditional Chinese skipped for zh-TW target', isSameLang('這是一個繁體中文句子，用來測試語言檢測功能。', 'zh-TW'));
check('Simplified not skipped for zh-TW target', !isSameLang('这是一个简体中文句子，用来测试语言检测功能。', 'zh-TW'));
check('Traditional not skipped for zh-CN target', !isSameLang('這是一個繁體中文句子，用來測試語言檢測功能。', 'zh-CN'));
check('langFamily zh-CN -> zh-Hans', langFamily('zh-CN') === 'zh-Hans', langFamily('zh-CN'));
check('langFamily zh-TW -> zh-Hant', langFamily('zh-TW') === 'zh-Hant', langFamily('zh-TW'));
check('langFamily zh -> zh', langFamily('zh') === 'zh', langFamily('zh'));
check('dirForLang ar -> rtl', dirForLang('ar') === 'rtl');
check('dirForLang he-IL -> rtl', dirForLang('he-IL') === 'rtl');
check('dirForLang fa -> rtl', dirForLang('fa') === 'rtl');
check('dirForLang zh-CN -> ltr', dirForLang('zh-CN') === 'ltr');

check('empty text detects und', detectLang('') === 'und', detectLang(''));
check('symbols and digits detect und', detectLang('12345 !!! ---') === 'und', detectLang('12345 !!! ---'));
check('equal stopword scores tie to und', detectLang('the le') === 'und', detectLang('the le'));
const ja = 'こんにちは世界、これは日本語の文章です。';
const ko = '안녕하세요 세계 이것은 한국어 문장입니다.';
const ru = 'Привет, мир! Это русское предложение для проверки языка.';
const ar = 'مرحبا بالعالم هذا نص عربي لاختبار اكتشاف اللغة.';
const he = 'שלום עולם זהו משפט בעברית לבדיקת זיהוי השפה.';
const th = 'สวัสดีชาวโลก นี่คือประโยคภาษาไทยสำหรับทดสอบการตรวจจับภาษา';
const hi = 'नमस्ते दुनिया यह भाषा पहचान के परीक्षण के लिए एक हिंदी वाक्य है।';
const pt = 'O rato roqueiro é um personagem famoso que aparece em muitos desenhos e histórias para crianças com muita criatividade.';
const it = 'Il gatto è un animale domestico che vive in molte case e ama dormire tutto il giorno con tranquillità.';
check('Japanese detected as ja', detectLang(ja) === 'ja', detectLang(ja));
check('Korean detected as ko', detectLang(ko) === 'ko', detectLang(ko));
check('Russian detected as ru', detectLang(ru) === 'ru', detectLang(ru));
check('Arabic detected as ar', detectLang(ar) === 'ar', detectLang(ar));
check('Hebrew detected as he', detectLang(he) === 'he', detectLang(he));
check('Thai detected as th', detectLang(th) === 'th', detectLang(th));
check('Hindi detected as hi', detectLang(hi) === 'hi', detectLang(hi));
check('Portuguese detected as pt', detectLang(pt) === 'pt', detectLang(pt));
check('Italian detected as it', detectLang(it) === 'it', detectLang(it));
check('ambiguous Chinese characters detect plain zh', detectLang('你好世界') === 'zh', detectLang('你好世界'));

check('langFamily zh-HK -> zh-Hant', langFamily('zh-HK') === 'zh-Hant', langFamily('zh-HK'));
check('langFamily zh-MO -> zh-Hant', langFamily('zh-MO') === 'zh-Hant', langFamily('zh-MO'));
check('langFamily zh-Hans-CN -> zh-Hans', langFamily('zh-Hans-CN') === 'zh-Hans', langFamily('zh-Hans-CN'));
check('langFamily zh-SG -> zh-Hans', langFamily('zh-SG') === 'zh-Hans', langFamily('zh-SG'));
check('langFamily zh-MY -> zh-Hans', langFamily('zh-MY') === 'zh-Hans', langFamily('zh-MY'));
check('langFamily zh-TW is case-insensitive', langFamily('ZH-tw') === 'zh-Hant', langFamily('ZH-tw'));
check('langFamily jp alias -> ja', langFamily('jp') === 'ja', langFamily('jp'));
check('langFamily ja-JP drops region', langFamily('ja-JP') === 'ja', langFamily('ja-JP'));
check('langFamily en-US drops region', langFamily('en-US') === 'en', langFamily('en-US'));
check('langFamily fr-CA drops region', langFamily('fr-CA') === 'fr', langFamily('fr-CA'));

check('ambiguous Chinese counts as same for zh-CN target', isSameLang('你好世界', 'zh-CN'));
check('ambiguous Chinese counts as same for zh-TW target', isSameLang('你好世界', 'zh-TW'));
check('Japanese matches ja target', isSameLang(ja, 'ja'));
check('Japanese not skipped for zh-CN target', !isSameLang(ja, 'zh-CN'));
check('Russian matches ru target', isSameLang(ru, 'ru'));
check('Russian not skipped for en target', !isSameLang(ru, 'en'));
check('stopwordless Latin text is not treated as English', !isSameLang('jQuery', 'en'));

for (const lang of ['ar', 'ar-EG', 'he', 'he_IL', 'iw', 'fa', 'ur', 'ug', 'dv', 'yi', 'ji', 'ps', 'sd', 'ckb', 'CKB-IQ']) {
  check(`dirForLang ${lang} -> rtl`, dirForLang(lang) === 'rtl', dirForLang(lang));
}
for (const lang of ['en', 'en-US', 'fr-FR', 'zh-TW', 'ja', 'ru', 'th', 'hi', 'id', '']) {
  check(`dirForLang ${JSON.stringify(lang)} -> ltr`, dirForLang(lang) === 'ltr', dirForLang(lang));
}

{
  const originalDocument = (globalThis as { document?: unknown }).document;
  let lang: string | null = 'en-US';
  (globalThis as { document?: unknown }).document = {
    documentElement: { getAttribute: (name: string) => (name === 'lang' ? lang : null) },
  };
  check('pageLang normalizes html lang region', pageLang() === 'en', pageLang());
  lang = 'zh-TW';
  check('pageLang preserves Chinese script', pageLang() === 'zh-Hant', pageLang());
  lang = 'pt-BR';
  check('pageLang normalizes another region tag', pageLang() === 'pt', pageLang());
  lang = null;
  check('pageLang returns empty when lang is missing', pageLang() === '', pageLang());
  lang = '';
  check('pageLang returns empty for empty lang attribute', pageLang() === '', pageLang());
  if (originalDocument === undefined) delete (globalThis as { document?: unknown }).document;
  else (globalThis as { document?: unknown }).document = originalDocument;
}

console.log(`\n${pass}/${pass + fail} passed`);
if (fail) throw new Error(`${fail} language detection checks failed`);