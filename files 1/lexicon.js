/**
 * lexicon.js — resolve glyph pairs that are optically identical.
 *
 * Some characters are not distinguishable from pixels alone. In a bold sans,
 * lowercase 'l' and uppercase 'I' are the same rectangle; the ascender is ~4%
 * taller than the cap, which at typical caption sizes is about one pixel — below
 * the noise floor. No amount of feature weighting recovers information the image
 * doesn't contain.
 *
 * The fix is context, not vision. The confusion sets are small and fixed, so we
 * enumerate the variants of each suspect word and pick the one a wordlist knows.
 *
 * This stays inside the "no model" constraint: a wordlist is data, not weights.
 * ~40KB of common English gets you most of the way. You can read it, edit it,
 * and explain every decision it makes.
 */

/** Bidirectional confusion sets. Add pairs as you find them in real captions. */
export const CONFUSIONS = [
  ['l', 'I', '1', '|'],
  ['O', '0'],
  ['S', '5'],
  ['B', '8'],
  ['Z', '2'],
];

const CLASS_OF = new Map();
for (const set of CONFUSIONS) for (const ch of set) CLASS_OF.set(ch, set);

/** Every combination of substitutions for one token, capped to stay finite. */
function variants(word, cap = 64) {
  let out = [''];
  for (const ch of word) {
    const set = CLASS_OF.get(ch);
    const opts = set ? set : [ch];
    const next = [];
    for (const prefix of out) {
      for (const o of opts) {
        next.push(prefix + o);
        if (next.length > cap) return out.map((p) => p + ch);
      }
    }
    out = next;
  }
  return out;
}

/**
 * Score a variant against the lexicon. Casing is respected loosely: we look the
 * word up lowercased, but prefer variants whose casing looks like real writing
 * (all-lower, Capitalized, or ALL-CAPS) over ransom-note mixes like "HeIIo".
 */
function score(variant, lex) {
  const bare = variant.replace(/[^A-Za-z0-9']/g, '');
  if (!bare) return -1;
  const known = lex.has(bare.toLowerCase()) ? 1 : 0;
  if (!known) return -1;

  const letters = bare.replace(/[^A-Za-z]/g, '');
  let shapeBonus = 0;
  if (letters) {
    const allLower = letters === letters.toLowerCase();
    const allUpper = letters === letters.toUpperCase();
    const capitalized =
      letters[0] === letters[0].toUpperCase() && letters.slice(1) === letters.slice(1).toLowerCase();
    if (allLower || allUpper || capitalized) shapeBonus = 0.5;
  }
  return known + shapeBonus;
}

/**
 * Rewrite only the tokens the lexicon can improve. Unknown words (names, slang,
 * hashtags) are left exactly as the OCR saw them — a lexicon should never
 * invent text, only disambiguate between readings the pixels already allow.
 */
export function resolve(text, lexicon) {
  const lex = lexicon instanceof Set ? lexicon : new Set(lexicon);
  return text
    .split('\n')
    .map((line) =>
      line
        .split(' ')
        .map((token) => {
          if (!token || !/[a-zA-Z]/.test(token)) return token;
          if (![...token].some((c) => CLASS_OF.has(c))) return token;

          // Already a known word in a sane casing? Leave it alone.
          if (score(token, lex) >= 1.5) return token;

          let best = token, bestScore = score(token, lex);
          for (const v of variants(token)) {
            const s = score(v, lex);
            if (s > bestScore) {
              bestScore = s;
              best = v;
            }
          }
          return best;
        })
        .join(' ')
    )
    .join('\n');
}
