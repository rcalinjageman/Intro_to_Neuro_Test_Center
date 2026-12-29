/**
 * Randomization & distractor utilities.
 * Handles deduplication cleanly for multi-panel figures where the same
 * anatomical label appears more than once (e.g., coronal + sagittal views).
 */

import { normalizeAnswer } from './fuzzy.js';

export function shuffleArray(list) {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Returns unique label texts from a figure's labels array, preserving first casing
 * and counting how many boxes share each normalized text.
 */
export function groupUniqueLabels(labels = []) {
  const map = new Map();
  for (const lbl of labels) {
    const key = normalizeAnswer(lbl.text);
    if (!key) continue;
    if (!map.has(key)) {
      map.set(key, {
        key,
        text: lbl.text,
        count: 1,
        labelIds: [lbl.id],
      });
    } else {
      const entry = map.get(key);
      entry.count += 1;
      entry.labelIds.push(lbl.id);
    }
  }
  return Array.from(map.values());
}

/**
 * Builds deduplicated multiple-choice options for a target label on a figure.
 * Pulls distractors from other unique labels on the same figure first,
 * optionally falling back to extraPool if the figure has fewer than `choiceCount` unique labels.
 */
export function buildFigureMcqChoices(targetLabel, allLabels, choiceCount = 4, extraPool = []) {
  const targetKey = normalizeAnswer(targetLabel.text);
  const seen = new Set([targetKey]);
  const distractors = [];

  for (const lbl of shuffleArray(allLabels)) {
    const key = normalizeAnswer(lbl.text);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    distractors.push(lbl.text);
    if (distractors.length >= choiceCount - 1) break;
  }

  if (distractors.length < choiceCount - 1 && extraPool.length) {
    for (const candidate of shuffleArray(extraPool)) {
      const key = normalizeAnswer(candidate);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      distractors.push(candidate);
      if (distractors.length >= choiceCount - 1) break;
    }
  }

  const options = [
    { text: targetLabel.text, isCorrect: true },
    ...distractors.map((text) => ({ text, isCorrect: false })),
  ];

  return shuffleArray(options);
}
