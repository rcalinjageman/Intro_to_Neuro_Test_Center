/**
 * Shared data schema helpers, CC license catalog, attribution formatting,
 * and randomization helpers for the Course Self-Test system.
 */

export const CC_LICENSES = [
  { id: 'CC BY 4.0', label: 'CC BY 4.0 (Attribution)', url: 'https://creativecommons.org/licenses/by/4.0/' },
  { id: 'CC BY-SA 4.0', label: 'CC BY-SA 4.0 (Attribution-ShareAlike)', url: 'https://creativecommons.org/licenses/by-sa/4.0/' },
  { id: 'CC BY-NC 4.0', label: 'CC BY-NC 4.0 (Attribution-NonCommercial)', url: 'https://creativecommons.org/licenses/by-nc/4.0/' },
  { id: 'CC BY-NC-SA 4.0', label: 'CC BY-NC-SA 4.0 (Attribution-NonCommercial-ShareAlike)', url: 'https://creativecommons.org/licenses/by-nc-sa/4.0/' },
  { id: 'CC0 1.0', label: 'CC0 1.0 (Public Domain)', url: 'https://creativecommons.org/publicdomain/zero/1.0/' },
  { id: 'Public Domain', label: 'Public Domain', url: '' },
  { id: 'Custom', label: 'Custom / Other License', url: '' },
];

export function getLicenseUrl(licenseId) {
  const found = CC_LICENSES.find((l) => l.id === licenseId);
  return found ? found.url : '';
}

export function slugify(text, fallback = 'item') {
  const slug = String(text || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || fallback;
}

export function makeId(prefix = 'id') {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${rand}`;
}

/**
 * Detects phrases in MCQ options that mean option order should usually be locked
 * (e.g., "All of the above", "None of the above", "Both A and B").
 */
const LOCK_SHUFFLE_RE = /\b(all of the above|none of the above|both [a-d] and [a-d]|all of these|none of these|a and b|b and c|c and d)\b/i;

export function shouldLockOptionShuffle(options = []) {
  return options.some((opt) => {
    const text = typeof opt === 'string' ? opt : opt?.text || '';
    return LOCK_SHUFFLE_RE.test(text);
  });
}

export function normalizeFirebaseConfig(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const apiKey = String(raw.apiKey || '').trim();
  const projectId = String(raw.projectId || '').trim();
  const appId = String(raw.appId || '').trim();
  const authDomain = String(raw.authDomain || (projectId ? `${projectId}.firebaseapp.com` : '')).trim();
  if (!apiKey || !projectId || !appId) return null;
  return { apiKey, authDomain, projectId, appId };
}

export function normalizeCourse(raw = {}) {
  return {
    schemaVersion: 1,
    id: raw.id || slugify(raw.title || 'course', 'course'),
    title: raw.title || 'Untitled Course',
    code: raw.code || '',
    instructor: raw.instructor || '',
    term: raw.term || '',
    description: raw.description || '',
    firebase: normalizeFirebaseConfig(raw.firebase),
    attributionPresets: Array.isArray(raw.attributionPresets) ? raw.attributionPresets : [],
    chapters: Array.isArray(raw.chapters)
      ? raw.chapters.map((ch, idx) => ({
          id: ch.id || `ch-${idx + 1}`,
          number: ch.number ?? idx + 1,
          title: ch.title || `Chapter ${idx + 1}`,
          description: ch.description || '',
          quizzes: Array.isArray(ch.quizzes)
            ? ch.quizzes.map((q) => ({
                id: q.id || makeId('quiz'),
                title: q.title || 'Untitled Quiz',
                file: q.file || `data/quizzes/${q.id || 'quiz'}.json`,
                description: q.description || '',
                itemCount: q.itemCount ?? null,
                figureCount: q.figureCount ?? null,
              }))
            : [],
        }))
      : [],
  };
}

export function normalizeQuiz(raw = {}) {
  return {
    schemaVersion: 1,
    id: raw.id || makeId('quiz'),
    title: raw.title || 'Untitled Quiz',
    chapterId: raw.chapterId || '',
    description: raw.description || '',
    shuffleQuestions: raw.shuffleQuestions !== false,
    items: Array.isArray(raw.items) ? raw.items.map(normalizeItem) : [],
  };
}

export function normalizeItem(item = {}) {
  const type = item.type || 'mcq';
  if (type === 'figure') {
    return {
      id: item.id || makeId('fig'),
      type: 'figure',
      title: item.title || 'Figure Labeling',
      prompt: item.prompt || 'Identify the labeled structures on this figure.',
      image: item.image || '',
      naturalWidth: item.naturalWidth || 0,
      naturalHeight: item.naturalHeight || 0,
      maskStyle: item.maskStyle || 'solid', // 'solid' | 'numbered'
      interactionStyle: item.interactionStyle || 'occlusion', // 'occlusion' | 'pin'
      attribution: normalizeAttribution(item.attribution),
      labels: Array.isArray(item.labels)
        ? item.labels.map((lbl, idx) => ({
            id: lbl.id || makeId(`lbl${idx + 1}`),
            text: String(lbl.text || '').trim(),
            aliases: Array.isArray(lbl.aliases)
              ? lbl.aliases.map((a) => String(a).trim()).filter(Boolean)
              : [],
            hint: lbl.hint || '',
            note: lbl.note || '',
            box: {
              x: clamp01(lbl.box?.x ?? 0.1),
              y: clamp01(lbl.box?.y ?? 0.1),
              w: clamp01(lbl.box?.w ?? 0.14),
              h: clamp01(lbl.box?.h ?? 0.06),
            },
            pin: lbl.pin ? { x: clamp01(lbl.pin.x), y: clamp01(lbl.pin.y) } : null,
          }))
        : [],
      covers: Array.isArray(item.covers)
        ? item.covers.map((cov, idx) => ({
            id: cov.id || makeId(`cov${idx + 1}`),
            fill: cov.fill || '#ffffff',
            box: {
              x: clamp01(cov.box?.x ?? 0.1),
              y: clamp01(cov.box?.y ?? 0.1),
              w: clamp01(cov.box?.w ?? 0.15),
              h: clamp01(cov.box?.h ?? 0.1),
            },
          }))
        : [],
    };
  }

  if (type === 'short-answer') {
    return {
      id: item.id || makeId('sa'),
      type: 'short-answer',
      prompt: item.prompt || '',
      answer: String(item.answer || '').trim(),
      aliases: Array.isArray(item.aliases)
        ? item.aliases.map((a) => String(a).trim()).filter(Boolean)
        : [],
      hint: item.hint || '',
      explanation: item.explanation || '',
    };
  }

  if (type === 'matching') {
    return {
      id: item.id || makeId('match'),
      type: 'matching',
      prompt: item.prompt || 'Match each term with its correct description.',
      pairs: Array.isArray(item.pairs)
        ? item.pairs.map((p, idx) => ({
            id: p.id || makeId(`pair${idx + 1}`),
            term: String(p.term || '').trim(),
            definition: String(p.definition || '').trim(),
          }))
        : [],
      explanation: item.explanation || '',
    };
  }

  // Default: MCQ
  const options = Array.isArray(item.options)
    ? item.options.map((opt, idx) =>
        typeof opt === 'string'
          ? { id: `opt-${idx + 1}`, text: opt }
          : { id: opt.id || `opt-${idx + 1}`, text: String(opt.text || '') }
      )
    : [
        { id: 'opt-1', text: '' },
        { id: 'opt-2', text: '' },
        { id: 'opt-3', text: '' },
        { id: 'opt-4', text: '' },
      ];

  const defaultShuffle =
    typeof item.shuffleOptions === 'boolean'
      ? item.shuffleOptions
      : !shouldLockOptionShuffle(options);

  return {
    id: item.id || makeId('mcq'),
    type: 'mcq',
    prompt: item.prompt || '',
    options,
    correctOptionId: item.correctOptionId || options[0]?.id || 'opt-1',
    shuffleOptions: defaultShuffle,
    hint: item.hint || '',
    explanation: item.explanation || '',
  };
}

export function normalizeAttribution(attr = {}) {
  return {
    presetId: attr?.presetId || '',
    figureTitle: attr?.figureTitle || '',
    citation: attr?.citation || '',
    sourceUrl: attr?.sourceUrl || '',
    license: attr?.license || 'CC BY 4.0',
    licenseUrl: attr?.licenseUrl || getLicenseUrl(attr?.license || 'CC BY 4.0'),
    modifications: attr?.modifications || '',
  };
}

export function resolveAttribution(attr, presets = []) {
  const normalized = normalizeAttribution(attr);
  const preset = normalized.presetId
    ? presets.find((p) => p.id === normalized.presetId)
    : null;

  const citation = normalized.citation || preset?.citation || '';
  const license = normalized.license || preset?.license || 'CC BY 4.0';
  const licenseUrl = normalized.licenseUrl || preset?.licenseUrl || getLicenseUrl(license);
  const sourceUrl = normalized.sourceUrl || preset?.sourceUrl || '';
  const figureTitle = normalized.figureTitle || '';
  const modifications = normalized.modifications || '';

  return {
    figureTitle,
    citation,
    sourceUrl,
    license,
    licenseUrl,
    modifications,
    hasAny: Boolean(figureTitle || citation || sourceUrl || license),
  };
}

export function clamp01(val) {
  const n = Number(val);
  if (Number.isNaN(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

export function createEmptyFigureItem() {
  return normalizeItem({
    type: 'figure',
    title: 'New Figure',
    prompt: 'Identify the labeled structures on this figure.',
    labels: [],
  });
}

export function createEmptyMcqItem() {
  return normalizeItem({
    type: 'mcq',
    prompt: '',
    options: [
      { id: 'opt-1', text: '' },
      { id: 'opt-2', text: '' },
      { id: 'opt-3', text: '' },
      { id: 'opt-4', text: '' },
    ],
    correctOptionId: 'opt-1',
    shuffleOptions: true,
  });
}

export function createEmptyShortAnswerItem() {
  return normalizeItem({
    type: 'short-answer',
    prompt: '',
    answer: '',
    aliases: [],
  });
}

export function createEmptyMatchingItem() {
  return normalizeItem({
    type: 'matching',
    prompt: 'Match each term with its correct description.',
    pairs: [
      { id: 'pair-1', term: '', definition: '' },
      { id: 'pair-2', term: '', definition: '' },
      { id: 'pair-3', term: '', definition: '' },
    ],
  });
}
