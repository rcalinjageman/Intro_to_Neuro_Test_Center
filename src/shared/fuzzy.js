/**
 * Fuzzy text answer matching for student Recall mode & Short-Answer questions.
 * Handles case, punctuation, hyphens, leading articles, plural/singular variations,
 * synonyms/aliases, and forgiving Levenshtein spelling tolerance.
 */

export function normalizeAnswer(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '') // strip accents
    .replace(/['’`]/g, '')
    .replace(/[-–—_/]/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/^(the|a|an)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function singularizeToken(word) {
  if (word.length <= 3) return word;
  if (word.endsWith('ies') && word.length > 4) return `${word.slice(0, -3)}y`;
  if (word.endsWith('es') && /(s|x|z|ch|sh)es$/.test(word)) return word.slice(0, -2);
  if (word.endsWith('s') && !word.endsWith('ss') && !word.endsWith('us') && !word.endsWith('is')) {
    return word.slice(0, -1);
  }
  return word;
}

function normalizeSingular(str) {
  return normalizeAnswer(str)
    .split(' ')
    .map(singularizeToken)
    .join(' ');
}

export function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;

  const prev = new Array(b.length + 1);
  const curr = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;

  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= b.length; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}

function allowedDistanceFor(targetNorm) {
  const len = targetNorm.length;
  if (len <= 3) return 0;
  if (len <= 5) return 1;
  if (len <= 10) return 2;
  return Math.min(3, Math.floor(len * 0.2));
}

/**
 * Evaluates a student's typed response against a primary answer and optional aliases.
 * Returns { correct, status: 'exact'|'alias'|'close'|'wrong', canonical, message }
 */
export function evaluateTypedAnswer(input, canonical, aliases = []) {
  const userNorm = normalizeAnswer(input);
  if (!userNorm) {
    return {
      correct: false,
      status: 'empty',
      canonical,
      message: 'Type an answer to check it.',
    };
  }

  const primaryNorm = normalizeAnswer(canonical);
  const primarySing = normalizeSingular(canonical);
  const userSing = normalizeSingular(input);

  // 1. Exact canonical match (or singular/plural match)
  if (userNorm === primaryNorm) {
    return {
      correct: true,
      status: 'exact',
      canonical,
      message: `Correct: ${canonical}`,
    };
  }
  if (userSing === primarySing && primarySing.length > 0) {
    return {
      correct: true,
      status: 'close',
      canonical,
      message: `Correct! Standard form: ${canonical}`,
    };
  }

  // 2. Exact alias match
  const cleanAliases = (aliases || []).map((a) => String(a).trim()).filter(Boolean);
  for (const alias of cleanAliases) {
    const aliasNorm = normalizeAnswer(alias);
    if (userNorm === aliasNorm || userSing === normalizeSingular(alias)) {
      return {
        correct: true,
        status: 'alias',
        canonical,
        message: `Correct! (${canonical})`,
      };
    }
  }

  // 3. Fuzzy match against primary and aliases
  const candidates = [
    { raw: canonical, norm: primaryNorm, isPrimary: true },
    ...cleanAliases.map((a) => ({ raw: a, norm: normalizeAnswer(a), isPrimary: false })),
  ].filter((c) => c.norm.length > 0);

  let best = null;
  for (const cand of candidates) {
    const maxDist = allowedDistanceFor(cand.norm);
    if (maxDist === 0) continue;

    // Full-string Levenshtein
    const dist = levenshtein(userNorm, cand.norm);
    // Also compare spaceless (catches "fourthventricle" vs "fourth ventricle")
    const distCompact = levenshtein(
      userNorm.replace(/\s+/g, ''),
      cand.norm.replace(/\s+/g, '')
    );
    const effectiveDist = Math.min(dist, distCompact);

    if (effectiveDist <= maxDist) {
      if (!best || effectiveDist < best.dist) {
        best = { dist: effectiveDist, cand };
      }
    }
  }

  if (best) {
    return {
      correct: true,
      status: 'close',
      canonical,
      distance: best.dist,
      message: `Correct! Check spelling: ${canonical}`,
    };
  }

  return {
    correct: false,
    status: 'wrong',
    canonical,
    message: `Not quite. Try again or reveal the answer.`,
  };
}
