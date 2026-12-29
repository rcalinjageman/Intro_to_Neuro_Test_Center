/**
 * Client-side localStorage persistence for:
 * 1. Student mastery & quiz progress (no accounts/tracking server required).
 * 2. Instructor Studio local settings (Gemini API key & model—stays strictly in browser!).
 */

const PROGRESS_PREFIX = 'selftest_progress_v1:';
const STUDIO_SETTINGS_KEY = 'selftest_studio_settings_v1';

function safeJsonParse(raw, fallback) {
  try {
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export function loadCourseProgress(courseId = 'default') {
  const raw = localStorage.getItem(`${PROGRESS_PREFIX}${courseId}`);
  return safeJsonParse(raw, {
    quizzes: {}, // quizId -> { attempts, bestScore, lastStudied, items: { [itemKey]: { correct, missed, mastered } } }
  });
}

export function saveCourseProgress(courseId, progress) {
  try {
    localStorage.setItem(`${PROGRESS_PREFIX}${courseId}`, JSON.stringify(progress));
  } catch {
    // Ignore storage quota errors gracefully
  }
}

export function recordItemResult(courseId, quizId, itemKey, wasCorrect) {
  const progress = loadCourseProgress(courseId);
  if (!progress.quizzes[quizId]) {
    progress.quizzes[quizId] = {
      attempts: 0,
      bestScore: 0,
      lastStudied: null,
      items: {},
    };
  }
  const qProg = progress.quizzes[quizId];
  const prev = qProg.items[itemKey] || { correct: 0, missed: 0, streak: 0, mastered: false };
  if (wasCorrect) {
    prev.correct += 1;
    prev.streak += 1;
    if (prev.streak >= 1) prev.mastered = true;
  } else {
    prev.missed += 1;
    prev.streak = 0;
    prev.mastered = false;
  }
  prev.lastSeen = new Date().toISOString();
  qProg.items[itemKey] = prev;
  qProg.lastStudied = prev.lastSeen;
  saveCourseProgress(courseId, progress);
  return progress;
}

export function recordQuizCompletion(courseId, quizId, scorePercent) {
  const progress = loadCourseProgress(courseId);
  if (!progress.quizzes[quizId]) {
    progress.quizzes[quizId] = {
      attempts: 0,
      bestScore: 0,
      lastStudied: null,
      items: {},
    };
  }
  const qProg = progress.quizzes[quizId];
  qProg.attempts += 1;
  qProg.bestScore = Math.max(qProg.bestScore || 0, Math.round(scorePercent));
  qProg.lastStudied = new Date().toISOString();
  saveCourseProgress(courseId, progress);
  return progress;
}

export function resetCourseProgress(courseId = 'default') {
  localStorage.removeItem(`${PROGRESS_PREFIX}${courseId}`);
}

export function getQuizMasteryStats(progress, quizId, totalKeys = 0) {
  const qProg = progress?.quizzes?.[quizId];
  if (!qProg) {
    return { attempts: 0, bestScore: 0, masteredCount: 0, totalKeys, percent: 0, lastStudied: null };
  }
  const entries = Object.values(qProg.items || {});
  const masteredCount = entries.filter((e) => e.mastered).length;
  const denom = totalKeys > 0 ? totalKeys : entries.length;
  const percent = denom > 0 ? Math.min(100, Math.round((masteredCount / denom) * 100)) : qProg.bestScore || 0;
  return {
    attempts: qProg.attempts || 0,
    bestScore: qProg.bestScore || 0,
    masteredCount,
    totalKeys: denom,
    percent,
    lastStudied: qProg.lastStudied || null,
  };
}

export function loadStudioSettings() {
  const raw = localStorage.getItem(STUDIO_SETTINGS_KEY);
  const parsed = safeJsonParse(raw, {});
  return {
    geminiApiKey: parsed.geminiApiKey || '',
    geminiModel: parsed.geminiModel || 'gemini-3.5-flash-lite',
  };
}

export function saveStudioSettings(patch) {
  const current = loadStudioSettings();
  const next = { ...current, ...patch };
  localStorage.setItem(STUDIO_SETTINGS_KEY, JSON.stringify(next));
  return next;
}
