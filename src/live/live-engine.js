/**
 * Live Class Review Slide Builder & Response Aggregator.
 * Converts existing course quizzes (figures + standard questions) into
 * zero-leakage live polling slides and computes class distributions on Reveal.
 */

import { evaluateTypedAnswer, normalizeAnswer } from '../shared/fuzzy.js';
import { buildFigureMcqChoices, groupUniqueLabels, shuffleArray } from '../shared/random.js';

/**
 * Expands selected quiz items into an ordered deck of live polling slides.
 * figureStyle: 'figure-mcq' | 'figure-pin' | 'figure-recall'
 */
export function buildLiveDeck(items, {
  figureStyle = 'figure-mcq',
  shuffleSlides = false,
  maxLabelsPerFigure = 6,
} = {}) {
  const slides = [];

  // Shared distractor pool across figures in this deck
  const extraPool = [];
  for (const it of items) {
    if (it.type === 'figure') {
      for (const lbl of it.labels || []) {
        if (lbl.text) extraPool.push(lbl.text);
      }
    }
  }

  for (const item of items) {
    if (item.type === 'figure') {
      const labels = item.labels || [];
      if (!labels.length) continue;

      // For Pin mode, ask once per unique anatomical structure (so duplicate panels both count as valid targets!)
      if (figureStyle === 'figure-pin') {
        const groups = shuffleArray(groupUniqueLabels(labels)).slice(0, maxLabelsPerFigure);
        for (const grp of groups) {
          const targetBoxes = labels
            .filter((l) => grp.labelIds.includes(l.id))
            .map((l) => l.box);
          slides.push({
            stepId: `s-${slides.length}-${item.id}-${grp.labelIds[0]}`.slice(0, 72),
            publicPrompt: {
              kind: 'figure-pin',
              title: item.title || 'Figure Identification',
              prompt: `Tap on the figure: ${grp.text}`,
              targetName: grp.text,
              image: item.image,
              covers: item.covers || [],
              masks: labels.map((l) => ({ id: l.id, box: l.box })),
              activeMaskId: null,
              options: [],
            },
            secret: {
              correctText: grp.text,
              targetLabelIds: grp.labelIds,
              targetBoxes,
              explanation: labels.find((l) => l.id === grp.labelIds[0])?.note || '',
            },
          });
        }
      } else {
        // Figure-MCQ or Figure-Recall: pick up to maxLabelsPerFigure labels
        const picked = shuffleArray(labels).slice(0, maxLabelsPerFigure);
        for (const lbl of picked) {
          if (figureStyle === 'figure-recall') {
            slides.push({
              stepId: `s-${slides.length}-${item.id}-${lbl.id}`.slice(0, 72),
              publicPrompt: {
                kind: 'recall',
                title: item.title || 'Figure Recall',
                prompt: 'Type the name of the highlighted structure:',
                targetName: null,
                image: item.image,
                covers: item.covers || [],
                masks: labels.map((l) => ({ id: l.id, box: l.box })),
                activeMaskId: lbl.id,
                options: [],
              },
              secret: {
                correctText: lbl.text,
                aliases: lbl.aliases || [],
                explanation: lbl.note || '',
              },
            });
          } else {
            const choices = buildFigureMcqChoices(lbl, labels, 4, extraPool);
            const letters = ['A', 'B', 'C', 'D', 'E', 'F'];
            const options = choices.map((c, idx) => ({ id: letters[idx] || String(idx + 1), text: c.text }));
            const correctIdx = choices.findIndex((c) => c.isCorrect);
            slides.push({
              stepId: `s-${slides.length}-${item.id}-${lbl.id}`.slice(0, 72),
              publicPrompt: {
                kind: 'figure-mcq',
                title: item.title || 'Figure Identification',
                prompt: 'Which structure is highlighted on the figure?',
                targetName: null,
                image: item.image,
                covers: item.covers || [],
                masks: labels.map((l) => ({ id: l.id, box: l.box })),
                activeMaskId: lbl.id,
                options,
              },
              secret: {
                correctOptionId: options[correctIdx]?.id || 'A',
                correctText: lbl.text,
                explanation: lbl.note || '',
              },
            });
          }
        }
      }
      continue;
    }

    if (item.type === 'mcq') {
      const opts = item.shuffleOptions !== false ? shuffleArray(item.options || []) : [...(item.options || [])];
      const letters = ['A', 'B', 'C', 'D', 'E', 'F'];
      const mapped = opts.map((o, idx) => ({ id: letters[idx] || String(idx + 1), text: o.text, origId: o.id }));
      const correct = mapped.find((m) => m.origId === item.correctOptionId) || mapped[0];
      slides.push({
        stepId: `s-${slides.length}-${item.id}`.slice(0, 72),
        publicPrompt: {
          kind: 'mcq',
          title: 'Concept Check',
          prompt: item.prompt,
          targetName: null,
          image: null,
          covers: [],
          masks: [],
          activeMaskId: null,
          options: mapped.map(({ id, text }) => ({ id, text })),
        },
        secret: {
          correctOptionId: correct?.id || 'A',
          correctText: correct?.text || '',
          explanation: item.explanation || '',
        },
      });
      continue;
    }

    if (item.type === 'short-answer') {
      slides.push({
        stepId: `s-${slides.length}-${item.id}`.slice(0, 72),
        publicPrompt: {
          kind: 'recall',
          title: 'Short-Answer Recall',
          prompt: item.prompt,
          targetName: null,
          image: null,
          covers: [],
          masks: [],
          activeMaskId: null,
          options: [],
        },
        secret: {
          correctText: item.answer,
          aliases: item.aliases || [],
          explanation: item.explanation || '',
        },
      });
      continue;
    }

    if (item.type === 'matching' && Array.isArray(item.pairs) && item.pairs.length >= 2) {
      // Convert matching pairs into quick live MCQ checks
      const allDefs = item.pairs.map((p) => p.definition);
      for (const pair of item.pairs) {
        const distractors = shuffleArray(allDefs.filter((d) => d !== pair.definition)).slice(0, 3);
        const rawChoices = shuffleArray([
          { text: pair.definition, isCorrect: true },
          ...distractors.map((text) => ({ text, isCorrect: false })),
        ]);
        const letters = ['A', 'B', 'C', 'D'];
        const options = rawChoices.map((c, idx) => ({ id: letters[idx], text: c.text }));
        const correctIdx = rawChoices.findIndex((c) => c.isCorrect);
        slides.push({
          stepId: `s-${slides.length}-${item.id}-${pair.id}`.slice(0, 72),
          publicPrompt: {
            kind: 'mcq',
            title: 'Matching Check',
            prompt: `Which description matches "${pair.term}"?`,
            targetName: null,
            image: null,
            covers: [],
            masks: [],
            activeMaskId: null,
            options,
          },
          secret: {
            correctOptionId: options[correctIdx]?.id || 'A',
            correctText: pair.definition,
            explanation: item.explanation || '',
          },
        });
      }
    }
  }

  return shuffleSlides ? shuffleArray(slides) : slides;
}

/**
 * Aggregates raw student responses for a slide into a clean revealedResult payload
 * (written once by the instructor to the session doc so students also see the chart).
 */
export function aggregateSlideResponses(slide, responses = []) {
  const kind = slide.publicPrompt.kind;
  const totalResponses = responses.length;

  if (kind === 'mcq' || kind === 'figure-mcq') {
    const counts = new Map();
    for (const opt of slide.publicPrompt.options) counts.set(opt.id, 0);
    for (const r of responses) {
      if (r.optionId && counts.has(r.optionId)) {
        counts.set(r.optionId, counts.get(r.optionId) + 1);
      }
    }
    const distribution = slide.publicPrompt.options.map((opt) => {
      const count = counts.get(opt.id) || 0;
      const percent = totalResponses > 0 ? Math.round((count / totalResponses) * 100) : 0;
      return {
        key: opt.id,
        label: `${opt.id}. ${opt.text}`,
        count,
        percent,
        isCorrect: opt.id === slide.secret.correctOptionId,
      };
    });
    const correctCount = counts.get(slide.secret.correctOptionId) || 0;
    return {
      correctOptionId: slide.secret.correctOptionId,
      correctText: slide.secret.correctText,
      explanation: slide.secret.explanation || '',
      totalResponses,
      correctPercent: totalResponses > 0 ? Math.round((correctCount / totalResponses) * 100) : 0,
      distribution,
      pins: [],
    };
  }

  if (kind === 'figure-pin') {
    const boxes = slide.secret.targetBoxes || [];
    const pad = 0.025; // generous touch tolerance around target box
    let correctCount = 0;
    const pins = [];

    for (const r of responses) {
      if (!r.pin || typeof r.pin.x !== 'number' || typeof r.pin.y !== 'number') continue;
      const hit = boxes.some(
        (b) =>
          r.pin.x >= b.x - pad &&
          r.pin.x <= b.x + b.w + pad &&
          r.pin.y >= b.y - pad &&
          r.pin.y <= b.y + b.h + pad
      );
      if (hit) correctCount += 1;
      pins.push({
        x: Math.round(r.pin.x * 1000) / 1000,
        y: Math.round(r.pin.y * 1000) / 1000,
        correct: hit,
      });
    }

    return {
      correctOptionId: null,
      correctText: slide.secret.correctText,
      targetLabelIds: slide.secret.targetLabelIds || [],
      explanation: slide.secret.explanation || '',
      totalResponses: pins.length,
      correctPercent: pins.length > 0 ? Math.round((correctCount / pins.length) * 100) : 0,
      distribution: [
        {
          key: 'hit',
          label: `On target (${slide.secret.correctText})`,
          count: correctCount,
          percent: pins.length > 0 ? Math.round((correctCount / pins.length) * 100) : 0,
          isCorrect: true,
        },
        {
          key: 'miss',
          label: 'Other area',
          count: Math.max(0, pins.length - correctCount),
          percent: pins.length > 0 ? Math.round(((pins.length - correctCount) / pins.length) * 100) : 0,
          isCorrect: false,
        },
      ],
      pins: pins.slice(0, 300), // keep doc payload comfortably small
    };
  }

  // Recall (typed answers): cluster fuzzy-correct answers + top wrong answers
  let correctCount = 0;
  const wrongBuckets = new Map(); // norm -> { label, count }

  for (const r of responses) {
    const raw = String(r.text || '').trim();
    if (!raw) continue;
    const ev = evaluateTypedAnswer(raw, slide.secret.correctText, slide.secret.aliases || []);
    if (ev.correct) {
      correctCount += 1;
    } else {
      const norm = normalizeAnswer(raw) || raw.toLowerCase();
      const prev = wrongBuckets.get(norm);
      if (prev) prev.count += 1;
      else wrongBuckets.set(norm, { label: raw, count: 1 });
    }
  }

  const topWrong = Array.from(wrongBuckets.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 6);

  const distribution = [
    {
      key: 'correct',
      label: `${slide.secret.correctText} (Correct / Close Spelling)`,
      count: correctCount,
      percent: totalResponses > 0 ? Math.round((correctCount / totalResponses) * 100) : 0,
      isCorrect: true,
    },
    ...topWrong.map((w, idx) => ({
      key: `w-${idx}`,
      label: w.label,
      count: w.count,
      percent: totalResponses > 0 ? Math.round((w.count / totalResponses) * 100) : 0,
      isCorrect: false,
    })),
  ];

  return {
    correctOptionId: null,
    correctText: slide.secret.correctText,
    explanation: slide.secret.explanation || '',
    totalResponses,
    correctPercent: totalResponses > 0 ? Math.round((correctCount / totalResponses) * 100) : 0,
    distribution,
    pins: [],
  };
}
