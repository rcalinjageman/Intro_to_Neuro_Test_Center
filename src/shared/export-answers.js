/**
 * Generates clean, high-signal accepted answer sets for Canvas QTI fill-in-the-blank
 * and short-answer questions:
 *   - Canonical answer + all instructor aliases
 *   - Singular/plural, hyphen/space, and ordinal word<->number variants
 *   - Safe, common scientific/neuroanatomy spelling variations (e.g., double-letter slips,
 *     ventricle/ventrical, aqueduct/aquaduct, myelin/mielin, amygdala/amigdala)
 *   - Optional AI-suggested common student misspellings
 */

const ORDINAL_PAIRS = [
  ['first', '1st'],
  ['second', '2nd'],
  ['third', '3rd'],
  ['fourth', '4th'],
  ['fifth', '5th'],
];

const PHONETIC_RULES = [
  // Common anatomy/science suffix & vowel typos
  [/ventricle(s)?/gi, 'ventrical$1'],
  [/aqueduct/gi, 'aquaduct'],
  [/aqueduct/gi, 'aquiduct'],
  [/cerebell/gi, 'cerbell'],
  [/cerebr/gi, 'cerbr'],
  [/myelin/gi, 'mielin'],
  [/myelin/gi, 'mylin'],
  [/amygdala/gi, 'amigdala'],
  [/amygdala/gi, 'amygdyla'],
  [/hippocamp/gi, 'hipocamp'],
  [/thalam/gi, 'thalim'],
  [/mening/gi, 'menning'],
  [/oligodendro/gi, 'oligodendra'],
  [/astrocyte/gi, 'astrosite'],
  [/synapse/gi, 'sinapse'],
  [/synaptic/gi, 'sinaptic'],
  [/gyrus/gi, 'girus'],
  [/sulcus/gi, 'sulcas'],
  [/parietal/gi, 'pariental'],
  [/occipital/gi, 'ocipital'],
  [/occipital/gi, 'occipetal'],
  [/medulla/gi, 'medula'],
  [/dendrite/gi, 'dendryte'],
  [/nucleus/gi, 'nuclues'],
  [/nuclei/gi, 'nuclie'],
  [/ph/gi, 'f'],
  [/ae/gi, 'e'],
  [/oe/gi, 'e'],
  [/ence\b/gi, 'ance'],
  [/ance\b/gi, 'ence'],
  [/tion\b/gi, 'sion'],
];

function toggleSingularPlural(phrase) {
  const words = phrase.trim().split(/\s+/);
  if (!words.length) return [];
  const last = words[words.length - 1];
  const prefix = words.slice(0, -1).join(' ');
  const join = (w) => (prefix ? `${prefix} ${w}` : w);
  const out = [];

  if (last.length > 4 && /ies$/i.test(last)) {
    out.push(join(last.replace(/ies$/i, 'y')));
  } else if (last.length > 4 && /s$/i.test(last) && !/(ss|us|is)$/i.test(last)) {
    out.push(join(last.slice(0, -1)));
  } else if (last.length > 3 && !/(s|x|z)$/i.test(last)) {
    if (/y$/i.test(last) && !/[aeiou]y$/i.test(last)) {
      out.push(join(`${last.slice(0, -1)}ies`));
    } else {
      out.push(join(`${last}s`));
    }
  }
  return out;
}

function reduceDoubleLetters(str) {
  // e.g., "hippocampus" -> "hipocampus", "afferent" -> "aferent", "cerebellum" -> "cerebelum"
  const out = [];
  const re = /([bcdfghjklmnpqrstvwxz])\1/gi;
  let m;
  while ((m = re.exec(str)) !== null) {
    const candidate = str.slice(0, m.index) + m[1] + str.slice(m.index + 2);
    out.push(candidate);
  }
  return out;
}

/**
 * Returns a clean, deduplicated array of accepted answer strings for Canvas QTI.
 */
export function generateAcceptedAnswers(canonical, aliases = [], {
  includeMisspellings = true,
  aiMisspellings = [],
  maxVariants = 20,
} = {}) {
  const seen = new Set();
  const result = [];

  const add = (val) => {
    const cleaned = String(val || '').replace(/\s+/g, ' ').trim();
    if (!cleaned || cleaned.length > 140) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    result.push(cleaned);
  };

  // 1. Canonical & explicit instructor aliases always come first
  const seeds = [canonical, ...(aliases || [])].map((s) => String(s || '').trim()).filter(Boolean);
  for (const s of seeds) add(s);

  // 2. Leading article / hyphen / punctuation / singular-plural / ordinal variants
  for (const s of [...seeds]) {
    add(s.replace(/^(the|a|an)\s+/i, ''));
    if (/[-–—]/.test(s)) {
      add(s.replace(/[-–—]/g, ' '));
      add(s.replace(/[-–—]/g, ''));
    }
    if (/\s/.test(s) && s.length <= 20) {
      add(s.replace(/\s+/g, ''));
    }
    for (const sp of toggleSingularPlural(s)) add(sp);
    for (const [word, num] of ORDINAL_PAIRS) {
      const wRe = new RegExp(`\\b${word}\\b`, 'gi');
      const nRe = new RegExp(`\\b${num}\\b`, 'gi');
      if (wRe.test(s)) add(s.replace(wRe, num));
      if (nRe.test(s)) add(s.replace(nRe, word));
    }
  }

  // 3. AI-suggested realistic student misspellings (high priority if provided)
  if (includeMisspellings && Array.isArray(aiMisspellings)) {
    for (const m of aiMisspellings) add(m);
  }

  // 4. Deterministic safe spelling variations
  if (includeMisspellings) {
    const baseSnapshot = [...result].slice(0, 6);
    for (const term of baseSnapshot) {
      if (term.length < 5) continue;
      for (const dbl of reduceDoubleLetters(term)) add(dbl);
      for (const [pattern, replacement] of PHONETIC_RULES) {
        if (pattern.test(term)) {
          pattern.lastIndex = 0;
          add(term.replace(pattern, replacement));
        }
        pattern.lastIndex = 0;
      }
    }
  }

  return result.slice(0, maxVariants);
}
