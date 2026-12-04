// =====================================================================================================================
// PROFANITY FILTER – for everything players type that other players see: tank names, World Mode phone messages, and
// account names shown in the game.
// Built on "obscenity" (English), which already sees through the usual disguises: l33t speak (sh1t, @ss), spaced or
// dotted letters (f u c k, f.u.c.k), repeated letters (fuuuuck) and lookalike Unicode letters, while leaving innocent
// words alone ("Scunthorpe", "assassin", "classic", "Dickens"). A short list of common slurs and swear words in other
// languages players often use (Spanish, Portuguese, French, German, Italian, Dutch, Polish, Turkish, Russian
// transliterated) is added on top, matched as whole words so they don't hit innocent names.
//   clean(text)        -> the text with each bad word replaced by asterisks (keeps its length)
//   cleanName(text, n) -> a display name: control characters removed, trimmed, at most n characters, censored
//   isProfane(text)    -> true when anything matched
// =====================================================================================================================
const { RegExpMatcher, TextCensor, DataSet, pattern, englishDataset, englishRecommendedTransformers, asteriskCensorStrategy } = require('obscenity');

// Other languages. `|word|` = whole word only (obscenity's pattern syntax; [x] would mean "optional x").
const EXTRA = [
    // Spanish
    'puta', 'puto', 'pendejo', 'pendeja', 'cabron', 'cabrón', 'gilipollas', 'maricon', 'maricón', 'coño', 'verga', 'chingada', 'chinga tu madre', 'hijo de puta', 'culero', 'joto',
    // Portuguese
    'caralho', 'porra', 'buceta', 'viado', 'filho da puta', 'arrombado', 'vagabunda', 'fdp',
    // French
    'putain', 'salope', 'connard', 'connasse', 'enculé', 'encule', 'nique ta mere', 'nique ta mère', 'pd', 'fils de pute',
    // German
    'scheisse', 'scheiße', 'hurensohn', 'fotze', 'wichser', 'arschloch', 'schwuchtel',
    // Italian
    'cazzo', 'vaffanculo', 'stronzo', 'puttana', 'troia', 'frocio',
    // Dutch
    'kanker', 'kut', 'godverdomme', 'hoer', 'flikker',
    // Polish
    'kurwa', 'chuj', 'pierdol', 'jebać', 'jebac', 'skurwysyn', 'pedał',
    // Turkish
    'orospu', 'siktir', 'amına koyayım', 'amina koyayim', 'piç',
    // Russian (transliterated)
    'suka blyat', 'blyat', 'cyka blyat', 'pidor', 'pidar', 'nahui', 'nahuy', 'huesos', 'ebat'
];
// Hate symbols / extremist shorthand that show up in names
const EXTRA_EN = ['heil hitler', 'sieg heil', '1488', 'kkk', 'nazi', 'white power'];

function buildDataset() {
    const ds = new DataSet().addAll(englishDataset);
    for (const w of [...EXTRA, ...EXTRA_EN]) {
        const esc = w.toLowerCase().replace(/[[\]|?\\]/g, '');
        try { ds.addPhrase(p => p.setMetadata({ originalWord: w }).addPattern(pattern`|${esc}|`)); } catch (e) { /* a word the pattern syntax can't take is skipped */ }
    }
    return ds.build();
}

let matcher = null, censor = null;
try {
    const built = buildDataset();
    matcher = new RegExpMatcher({ ...built, ...englishRecommendedTransformers, whitelistedTerms: [...(built.whitelistedTerms || []), 'pussycat', 'pussy cat', 'puss in boots'] });
    censor = new TextCensor().setStrategy(asteriskCensorStrategy());
} catch (e) {
    console.error('[Profanity] could not start the filter – names are not filtered:', e.message);
}

// Checked on the raw text (the matcher turns digits into letters, so numbers need their own check)
const RAW = [/1\s*4\s*[\/|\\-]?\s*8\s*8/g, /[\u5350\u534d]/g];
// Letters spelled out one at a time with a separator between them: "f u c k", "f.u.c.k", "f-u-c-k", "f_u_c_k"
const SPACED = /(?:^|(?<=[^\p{L}\p{N}]))(?:[\p{L}\p{N}@$!][ ._\-*~+]+){2,}[\p{L}\p{N}@$!](?=$|[^\p{L}\p{N}])/gu;
function base(s) { try { const m = matcher.getAllMatches(s, true); return m.length ? censor.applyTo(s, m) : s; } catch (e) { return s; } }
function clean(text) {
    let s = String(text == null ? '' : text);
    if (!matcher || !s) return s;
    for (const re of RAW) s = s.replace(re, m => m.replace(/\S/g, '*'));
    s = s.replace(SPACED, run => matcher.hasMatch(run.replace(/[ ._\-*~+]/g, '')) ? run.replace(/[^ ._\-~+]/g, '*') : run);
    return base(s);
}
function isProfane(text) { const s = String(text || ''); return !!matcher && clean(s) !== s; }
// Display names: no control / zero-width / bidi-override characters, collapsed spaces, a length cap, then censored.
function cleanName(text, max = 15, fallback = 'Unnamed') {
    let s = String(text == null ? '' : text).replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g, '').replace(/\s+/g, ' ').trim();
    s = Array.from(s).slice(0, max).join('');                     // by characters, so emoji aren't cut in half
    if (!s) return fallback;
    const c = clean(s);
    return /^[\s*]*$/.test(c) ? fallback : c;                       // a name that was nothing but a bad word
}

module.exports = { clean, cleanName, isProfane };
