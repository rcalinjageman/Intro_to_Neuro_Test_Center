/**
 * Direct browser-to-Gemini REST client for Instructor Studio:
 * 1. Auto-detect figure labels + bounding boxes from textbook diagrams.
 * 2. Bulk-parse pasted quiz text (Word/Docs/PDF) into structured MCQ/Short-Answer/Matching JSON.
 *
 * Security note: The API key is passed only from the instructor's local browser storage
 * and never saved to the course repository.
 */

import { clamp01, makeId, normalizeItem, shouldLockOptionShuffle } from './schema.js';

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function callGemini({ apiKey, model = 'gemini-3.6-flash', contents, generationConfig = {}, maxRetries = 2 }) {
  const cleanKey = String(apiKey || '').trim();
  if (!cleanKey) {
    throw new Error('Add your Gemini API key in Studio Settings first.');
  }
  const cleanModel = String(model || 'gemini-3.6-flash').trim();
  const url = `${GEMINI_API_BASE}/${encodeURIComponent(cleanModel)}:generateContent`;

  let lastErr = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': cleanKey,
        },
        body: JSON.stringify({
          contents,
          generationConfig,
        }),
      });
    } catch (err) {
      lastErr = new Error(`Network error reaching Gemini API: ${err.message}`);
      if (attempt < maxRetries) {
        await sleep(1400 * (attempt + 1));
        continue;
      }
      throw lastErr;
    }

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const apiMsg = data?.error?.message || `HTTP ${res.status}`;
      // Automatically retry transient overload / timeout / rate-limit responses
      if ((res.status === 429 || res.status === 500 || res.status === 503 || res.status === 504) && attempt < maxRetries) {
        await sleep(1800 * (attempt + 1));
        continue;
      }
      if (res.status === 400 || res.status === 403) {
        throw new Error(`Gemini API key or request error: ${apiMsg}`);
      }
      if (res.status === 404) {
        throw new Error(`Gemini model "${cleanModel}" was not found. Click "Fetch Available Models" in Settings to pick an active model. (${apiMsg})`);
      }
      if (res.status === 429 || res.status === 503 || res.status === 504) {
        throw new Error(`Model "${cleanModel}" is temporarily overloaded or timed out. Try switching to another Flash model in Settings. (${apiMsg})`);
      }
      throw new Error(`Gemini API error: ${apiMsg}`);
    }

    const text = data?.candidates?.[0]?.content?.parts
      ?.map((p) => p.text || '')
      .join('')
      .trim();

    if (!text) {
      throw new Error('Gemini returned an empty response. Try again or check image clarity.');
    }
    return text;
  }
  throw lastErr || new Error('Gemini request failed.');
}

/**
 * Fetches live generateContent-capable Gemini models available for the given API key.
 */
export async function listAvailableGeminiModels(apiKey) {
  const cleanKey = String(apiKey || '').trim();
  if (!cleanKey) throw new Error('Enter your Gemini API key first.');
  const res = await fetch(`${GEMINI_API_BASE}?pageSize=100`, {
    headers: { 'x-goog-api-key': cleanKey },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error?.message || `HTTP ${res.status}`);
  }
  const models = (data.models || [])
    .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
    .map((m) => ({
      id: String(m.name || '').replace(/^models\//, ''),
      displayName: m.displayName || m.name,
    }))
    .filter((m) => /gemini/i.test(m.id) && !/(embedding|tts|imagen|veo|audio-only)/i.test(m.id));

  // Put Flash models first since they are fastest & cheapest for figure/quiz tasks
  models.sort((a, b) => {
    const aFlash = /flash/i.test(a.id) ? 0 : 1;
    const bFlash = /flash/i.test(b.id) ? 0 : 1;
    if (aFlash !== bFlash) return aFlash - bFlash;
    return b.id.localeCompare(a.id);
  });
  return models;
}

export async function testGeminiKey({ apiKey, model = 'gemini-3.5-flash-lite' }) {
  const text = await callGemini({
    apiKey,
    model,
    contents: [{ role: 'user', parts: [{ text: 'Reply with the single word: OK' }] }],
    generationConfig: { temperature: 0, maxOutputTokens: 16 },
  });
  return text;
}

/**
 * Sends a flattened white-background figure to Gemini Vision and extracts
 * every anatomical/diagram label with normalized bounding boxes (0..1).
 */
export async function detectFigureLabels({ apiKey, model = 'gemini-3.5-flash-lite', base64, mimeType = 'image/png' }) {
  const prompt = [
    'You are assisting a college professor building an interactive figure-labeling self-test.',
    'Identify every text label in this scientific/textbook figure that names a structure, region, pathway, or feature.',
    'Rules:',
    '- Return tight bounding boxes around ONLY the label text itself (do NOT include leader lines, arrows, or anatomical artwork).',
    '- If a single label wraps across 2 or 3 lines (e.g., "Lateral\\nventricles"), return ONE merged bounding box covering all lines of that label and join the text with a space ("Lateral ventricles").',
    '- If the figure has multiple panels (e.g. anterior and lateral views) that label the same structure twice, include BOTH label occurrences with their separate bounding boxes.',
    '- EXCLUDE figure captions, titles, panel letters like "(A)" or "(B)", scale bars, and copyright/source footers.',
    '- Provide 0-3 helpful synonyms or standard abbreviations in `aliases` (for example, "CNS" or "prefrontal cortex" -> ["PFC"]).',
    '- Coordinates in `box_2d` MUST be [ymin, xmin, ymax, xmax] scaled from 0 to 1000.',
  ].join('\n');

  const responseSchema = {
    type: 'OBJECT',
    properties: {
      suggestedTitle: { type: 'STRING' },
      labels: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            text: { type: 'STRING' },
            aliases: {
              type: 'ARRAY',
              items: { type: 'STRING' },
            },
            hint: { type: 'STRING' },
            box_2d: {
              type: 'ARRAY',
              items: { type: 'INTEGER' },
            },
          },
          required: ['text', 'box_2d'],
        },
      },
    },
    required: ['labels'],
  };

  const rawText = await callGemini({
    apiKey,
    model,
    contents: [
      {
        role: 'user',
        parts: [
          { inline_data: { mime_type: mimeType, data: base64 } },
          { text: prompt },
        ],
      },
    ],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: 'application/json',
      responseSchema,
    },
  });

  const parsed = parseJsonSafe(rawText);
  const rawLabels = Array.isArray(parsed?.labels) ? parsed.labels : [];

  const padX = 0.006;
  const padY = 0.006;

  const labels = rawLabels
    .filter((item) => item?.text && Array.isArray(item.box_2d) && item.box_2d.length === 4)
    .map((item, idx) => {
      const [ymin, xmin, ymax, xmax] = item.box_2d.map((n) => Number(n) / 1000);
      const x1 = clamp01(Math.min(xmin, xmax) - padX);
      const y1 = clamp01(Math.min(ymin, ymax) - padY);
      const x2 = clamp01(Math.max(xmin, xmax) + padX);
      const y2 = clamp01(Math.max(ymin, ymax) + padY);
      return {
        id: makeId(`lbl${idx + 1}`),
        text: String(item.text).replace(/\s+/g, ' ').trim(),
        aliases: Array.isArray(item.aliases)
          ? item.aliases.map((a) => String(a).trim()).filter(Boolean)
          : [],
        hint: String(item.hint || '').trim(),
        note: '',
        box: {
          x: round4(x1),
          y: round4(y1),
          w: round4(Math.max(0.03, x2 - x1)),
          h: round4(Math.max(0.025, y2 - y1)),
        },
        pin: null,
      };
    });

  return {
    suggestedTitle: parsed?.suggestedTitle || '',
    labels,
  };
}

/**
 * Converts pasted raw quiz text (from Word, Google Docs, notes, etc.) into
 * structured MCQ, Short-Answer, and Matching question items.
 */
export async function parseBulkQuestions({ apiKey, model = 'gemini-3.5-flash-lite', rawText }) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) {
    throw new Error('Paste some quiz text or questions first.');
  }

  const prompt = [
    'Convert the instructor-provided quiz text below into structured self-test questions.',
    'Supported question types: "mcq", "short-answer", and "matching".',
    'Rules:',
    '- Preserve the academic accuracy and wording of the instructor text.',
    '- For "mcq": provide 2-6 options (strip leading letters like "A.", "B.", "1)" from option text), set `correctIndex` (0-based), and set `shuffleOptions` to false whenever an option says "All of the above", "None of the above", "Both A and B", or relies on fixed order; otherwise true.',
    '- For "short-answer": provide `answer` and helpful `aliases` (common abbreviations/synonyms).',
    '- For "matching": provide `pairs` of `{ term, definition }`.',
    '- Include a concise `explanation` if the source text provides one or if a brief 1-sentence study explanation is clearly helpful.',
    '- If the input is just a list of vocab terms and definitions, create either "short-answer" or "matching" items appropriately.',
    '',
    'INSTRUCTOR TEXT:',
    trimmed,
  ].join('\n');

  const responseSchema = {
    type: 'OBJECT',
    properties: {
      items: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            type: { type: 'STRING', enum: ['mcq', 'short-answer', 'matching'] },
            prompt: { type: 'STRING' },
            options: { type: 'ARRAY', items: { type: 'STRING' } },
            correctIndex: { type: 'INTEGER' },
            shuffleOptions: { type: 'BOOLEAN' },
            answer: { type: 'STRING' },
            aliases: { type: 'ARRAY', items: { type: 'STRING' } },
            pairs: {
              type: 'ARRAY',
              items: {
                type: 'OBJECT',
                properties: {
                  term: { type: 'STRING' },
                  definition: { type: 'STRING' },
                },
                required: ['term', 'definition'],
              },
            },
            hint: { type: 'STRING' },
            explanation: { type: 'STRING' },
          },
          required: ['type', 'prompt'],
        },
      },
    },
    required: ['items'],
  };

  const rawJson = await callGemini({
    apiKey,
    model,
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.2,
      responseMimeType: 'application/json',
      responseSchema,
    },
  });

  const parsed = parseJsonSafe(rawJson);
  const rawItems = Array.isArray(parsed?.items) ? parsed.items : [];

  return rawItems.map((q) => {
    if (q.type === 'mcq') {
      const opts = (q.options || []).map((text, idx) => ({
        id: `opt-${idx + 1}`,
        text: String(text || '').trim(),
      }));
      const safeIdx = Math.max(0, Math.min(opts.length - 1, Number(q.correctIndex) || 0));
      const lockShuffle = shouldLockOptionShuffle(opts);
      return normalizeItem({
        type: 'mcq',
        prompt: q.prompt,
        options: opts,
        correctOptionId: opts[safeIdx]?.id || 'opt-1',
        shuffleOptions: lockShuffle ? false : q.shuffleOptions !== false,
        hint: q.hint || '',
        explanation: q.explanation || '',
      });
    }
    if (q.type === 'matching') {
      return normalizeItem({
        type: 'matching',
        prompt: q.prompt,
        pairs: q.pairs || [],
        explanation: q.explanation || '',
      });
    }
    return normalizeItem({
      type: 'short-answer',
      prompt: q.prompt,
      answer: q.answer || '',
      aliases: q.aliases || [],
      hint: q.hint || '',
      explanation: q.explanation || '',
    });
  });
}

function parseJsonSafe(text) {
  const cleaned = String(text || '')
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  return JSON.parse(cleaned);
}

/**
 * Generates realistic common college-student misspellings & valid shorthand
 * for a batch of fill-in-the-blank terms (used optionally during Canvas QTI export).
 */
export async function generateMisspellingsBatch({ apiKey, model = 'gemini-3.6-flash', terms = [] }) {
  const unique = Array.from(new Set(terms.map((t) => String(t || '').trim()).filter(Boolean)));
  if (!unique.length) return {};

  const prompt = [
    'You are helping a college professor configure lenient auto-grading for Canvas LMS fill-in-the-blank questions.',
    'For each scientific/course term below, return 4 to 7 realistic, common student misspellings or close phonetic typos (plus standard abbreviations if any).',
    'Rules:',
    '- Only include plausible misspellings of THAT exact term (never include names of different structures).',
    '- Keep them concise and realistic (e.g., for "Cerebral aqueduct": ["cerebral aquaduct", "cereberal aqueduct", "cerbral aqueduct", "cerebral aquiduct"]).',
    '',
    'TERMS:',
    ...unique.map((t, i) => `${i + 1}. ${t}`),
  ].join('\n');

  const responseSchema = {
    type: 'OBJECT',
    properties: {
      entries: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            term: { type: 'STRING' },
            variants: { type: 'ARRAY', items: { type: 'STRING' } },
          },
          required: ['term', 'variants'],
        },
      },
    },
    required: ['entries'],
  };

  const rawJson = await callGemini({
    apiKey,
    model,
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.2,
      responseMimeType: 'application/json',
      responseSchema,
    },
  });

  const parsed = parseJsonSafe(rawJson);
  const map = {};
  for (const e of parsed?.entries || []) {
    if (e?.term && Array.isArray(e.variants)) {
      map[e.term.toLowerCase().trim()] = e.variants.map((v) => String(v || '').trim()).filter(Boolean);
    }
  }
  return map;
}

function round4(n) {
  return Math.round(n * 10000) / 10000;
}
