/**
 * Student Quiz App (index.html) + reusable mountQuizSession() for Studio Live Preview.
 * Features:
 * - Course landing grouped by Chapter -> Quizzes with local mastery progress
 * - Multi-Chapter Review Builder (select any chapters, filter types/unmastered, pick length)
 * - Randomized question ordering (with per-quiz override)
 * - Progressive Figure Modes (Explore, Drag/Tap Labeling, MCQ, Fuzzy Recall)
 * - Mastery retry cycle ("Practice Missed Items")
 */

import { shuffleArray } from '../shared/random.js';
import { normalizeCourse, normalizeQuiz } from '../shared/schema.js';
import {
  getQuizMasteryStats,
  loadCourseProgress,
  recordItemResult,
  recordQuizCompletion,
  resetCourseProgress,
} from '../shared/storage.js';
import { renderFigureRunner } from './figure-runner.js';
import { renderQuestionRunner } from './question-runner.js';

/**
 * Reusable quiz session runner. Used both by Student App and Instructor Studio Preview.
 */
export function mountQuizSession(container, {
  course,
  title,
  subtitle = '',
  entries, // array of { quizId, chapterTitle, item, onlyLabelIds? }
  shuffleItems = true,
  initialFigureMode = 'label',
  resolveImageUrl = async (path) => path,
  persistProgress = true,
  onExit = null,
}) {
  const orderedEntries = shuffleItems ? shuffleArray(entries) : [...entries];
  let idx = 0;
  let activeCleanup = null;
  let currentItemDone = false;

  // Build extra distractor pool across all figure labels in session (helps figures with <4 labels)
  const extraDistractorPool = [];
  for (const e of entries) {
    if (e.item.type === 'figure') {
      for (const lbl of e.item.labels || []) {
        if (lbl.text) extraDistractorPool.push(lbl.text);
      }
    }
  }

  const stats = {
    totalChecks: 0,
    correctChecks: 0,
    missedEntries: [], // { entry, missedLabelIds?, summaryText }
  };

  function cleanupActive() {
    if (activeCleanup) {
      activeCleanup.destroy();
      activeCleanup = null;
    }
  }

  async function renderStep() {
    cleanupActive();
    container.innerHTML = '';

    if (idx >= orderedEntries.length) {
      renderSummary();
      return;
    }

    const entry = orderedEntries[idx];
    const item = entry.item;
    currentItemDone = false;

    // Top bar
    const topBar = document.createElement('div');
    topBar.className = 'runner-topbar';

    const left = document.createElement('div');
    left.className = 'runner-title-group';

    if (onExit) {
      const backBtn = document.createElement('button');
      backBtn.type = 'button';
      backBtn.className = 'btn btn-sm';
      backBtn.textContent = '← Back';
      backBtn.addEventListener('click', () => {
        cleanupActive();
        onExit();
      });
      left.appendChild(backBtn);
    }

    const titleEl = document.createElement('div');
    const h = document.createElement('h1');
    h.style.fontSize = '1.15rem';
    h.textContent = title;
    titleEl.appendChild(h);
    if (entry.chapterTitle || subtitle) {
      const sub = document.createElement('div');
      sub.style.fontSize = '0.82rem';
      sub.style.color = 'var(--ink-muted)';
      sub.textContent = entry.chapterTitle || subtitle;
      titleEl.appendChild(sub);
    }
    left.appendChild(titleEl);

    const navBtns = document.createElement('div');
    navBtns.style.display = 'flex';
    navBtns.style.gap = '8px';

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'btn btn-primary btn-sm';
    nextBtn.textContent = idx + 1 < orderedEntries.length ? 'Next Item →' : 'View Results →';
    nextBtn.addEventListener('click', () => {
      idx += 1;
      renderStep();
    });

    navBtns.appendChild(nextBtn);
    topBar.append(left, navBtns);
    container.appendChild(topBar);

    // Progress bar
    const progWrap = document.createElement('div');
    progWrap.className = 'runner-progress-bar';

    const progMeta = document.createElement('div');
    progMeta.className = 'runner-progress-meta tabular';
    const leftMeta = document.createElement('span');
    leftMeta.textContent = `Item ${idx + 1} of ${orderedEntries.length}`;
    const rightMeta = document.createElement('span');
    rightMeta.textContent = `${Math.round((idx / Math.max(1, orderedEntries.length)) * 100)}% complete`;
    progMeta.append(leftMeta, rightMeta);

    const track = document.createElement('div');
    track.className = 'progress-track';
    const fill = document.createElement('div');
    fill.className = 'progress-fill';
    fill.style.width = `${Math.round((idx / Math.max(1, orderedEntries.length)) * 100)}%`;
    track.appendChild(fill);

    progWrap.append(progMeta, track);
    container.appendChild(progWrap);

    // Item host
    const host = document.createElement('div');
    container.appendChild(host);

    if (item.type === 'figure') {
      const resolvedUrl = await resolveImageUrl(item.image);
      activeCleanup = renderFigureRunner(host, {
        item,
        imageUrl: resolvedUrl,
        attributionPresets: course.attributionPresets || [],
        initialMode: initialFigureMode,
        onlyLabelIds: entry.onlyLabelIds || null,
        extraDistractorPool,
        onLabelResult: ({ itemId, labelId, wasCorrect }) => {
          stats.totalChecks += 1;
          if (wasCorrect) stats.correctChecks += 1;
          if (persistProgress) {
            recordItemResult(course.id, entry.quizId, `${itemId}:${labelId}`, wasCorrect);
          }
        },
        onComplete: ({ missedIds, missedTexts }) => {
          currentItemDone = true;
          if (missedIds.length > 0) {
            const already = stats.missedEntries.find((m) => m.entry.item.id === item.id);
            if (!already) {
              stats.missedEntries.push({
                entry: { ...entry, onlyLabelIds: missedIds },
                summaryText: `${item.title || 'Figure'}: ${missedTexts.join(', ')}`,
              });
            }
          }
          nextBtn.className = 'btn btn-success btn-sm';
        },
      });
    } else {
      activeCleanup = renderQuestionRunner(host, {
        item,
        onComplete: ({ wasCorrect }) => {
          currentItemDone = true;
          stats.totalChecks += 1;
          if (wasCorrect) stats.correctChecks += 1;
          if (persistProgress) {
            recordItemResult(course.id, entry.quizId, item.id, wasCorrect);
          }
          if (!wasCorrect) {
            stats.missedEntries.push({
              entry,
              summaryText: item.prompt,
            });
          }
          nextBtn.className = 'btn btn-success btn-sm';
        },
      });
    }
  }

  function renderSummary() {
    const pct = stats.totalChecks > 0
      ? Math.round((stats.correctChecks / stats.totalChecks) * 100)
      : 100;

    if (persistProgress) {
      const uniqueQuizIds = new Set(orderedEntries.map((e) => e.quizId));
      if (uniqueQuizIds.size === 1) {
        recordQuizCompletion(course.id, Array.from(uniqueQuizIds)[0], pct);
      }
    }

    const card = document.createElement('div');
    card.className = 'summary-card';

    const ring = document.createElement('div');
    ring.className = `score-ring tabular${pct >= 85 ? ' is-mastered' : ''}`;
    ring.textContent = `${pct}%`;

    const h2 = document.createElement('h2');
    h2.textContent = pct >= 90 ? 'Strong Mastery!' : pct >= 70 ? 'Good Progress!' : 'Keep Cycling Through!';

    const sub = document.createElement('p');
    sub.style.color = 'var(--ink-muted)';
    sub.textContent = stats.totalChecks > 0
      ? `You got ${stats.correctChecks} of ${stats.totalChecks} checks right on the first try.`
      : 'Session complete.';

    card.append(ring, h2, sub);

    if (stats.missedEntries.length > 0) {
      const missedBox = document.createElement('div');
      missedBox.className = 'missed-list';
      const mHead = document.createElement('strong');
      mHead.style.fontSize = '0.88rem';
      mHead.textContent = `Items to review (${stats.missedEntries.length}):`;
      missedBox.appendChild(mHead);

      for (const m of stats.missedEntries) {
        const line = document.createElement('div');
        line.style.fontSize = '0.85rem';
        line.style.color = 'var(--ink-body)';
        line.textContent = `• ${m.summaryText}`;
        missedBox.appendChild(line);
      }
      card.appendChild(missedBox);
    }

    const actions = document.createElement('div');
    actions.className = 'summary-actions';

    if (stats.missedEntries.length > 0) {
      const practiceMissedBtn = document.createElement('button');
      practiceMissedBtn.type = 'button';
      practiceMissedBtn.className = 'btn btn-primary';
      practiceMissedBtn.textContent = `Practice Missed (${stats.missedEntries.length})`;
      practiceMissedBtn.addEventListener('click', () => {
        mountQuizSession(container, {
          course,
          title: `${title} — Missed Items`,
          entries: stats.missedEntries.map((m) => m.entry),
          shuffleItems: true,
          initialFigureMode,
          resolveImageUrl,
          persistProgress,
          onExit,
        });
      });
      actions.appendChild(practiceMissedBtn);
    }

    const hasFigures = orderedEntries.some((e) => e.item.type === 'figure');
    if (hasFigures && initialFigureMode !== 'recall') {
      const recallBtn = document.createElement('button');
      recallBtn.type = 'button';
      recallBtn.className = 'btn btn-soft';
      recallBtn.textContent = 'Run Again in Recall (Type) Mode';
      recallBtn.addEventListener('click', () => {
        mountQuizSession(container, {
          course,
          title,
          subtitle,
          entries,
          shuffleItems,
          initialFigureMode: 'recall',
          resolveImageUrl,
          persistProgress,
          onExit,
        });
      });
      actions.appendChild(recallBtn);
    }

    const replayBtn = document.createElement('button');
    replayBtn.type = 'button';
    replayBtn.className = 'btn';
    replayBtn.textContent = 'Shuffle & Study Again';
    replayBtn.addEventListener('click', () => {
      mountQuizSession(container, {
        course,
        title,
        subtitle,
        entries,
        shuffleItems: true,
        initialFigureMode,
        resolveImageUrl,
        persistProgress,
        onExit,
      });
    });
    actions.appendChild(replayBtn);

    if (onExit) {
      const homeBtn = document.createElement('button');
      homeBtn.type = 'button';
      homeBtn.className = 'btn btn-ghost';
      homeBtn.textContent = 'Back to Course';
      homeBtn.addEventListener('click', onExit);
      actions.appendChild(homeBtn);
    }

    card.appendChild(actions);
    container.appendChild(card);
  }

  renderStep();
  return { destroy: cleanupActive };
}

/* ---------------- Main Student App Bootstrap ---------------- */

async function initStudentApp() {
  const root = document.getElementById('student-app');
  if (!root) return;

  const headerTitle = document.getElementById('header-course-title');
  const headerSub = document.getElementById('header-course-sub');
  const reviewBtnTop = document.getElementById('open-review-btn');
  const reviewDialog = document.getElementById('review-modal');

  let course;
  const quizCache = new Map();

  try {
    const res = await fetch(`data/course.json?t=${Date.now()}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    course = normalizeCourse(await res.json());
  } catch (err) {
    root.innerHTML = '';
    const errCard = document.createElement('div');
    errCard.className = 'card card-padded';
    errCard.innerHTML = '';
    const h = document.createElement('h2');
    h.textContent = 'Could not load course data';
    const p = document.createElement('p');
    p.style.marginTop = '8px';
    p.textContent =
      'Make sure you opened this page via a local server (double-click start-local.bat) or GitHub Pages, not directly as a file:// URL.';
    errCard.append(h, p);
    root.appendChild(errCard);
    return;
  }

  document.title = `${course.code ? `${course.code} — ` : ''}${course.title} Self-Tests`;
  if (headerTitle) headerTitle.textContent = course.title;
  if (headerSub) {
    headerSub.textContent = [course.code, course.instructor, course.term].filter(Boolean).join(' • ');
  }

  async function loadQuizFile(quizMeta) {
    if (quizCache.has(quizMeta.id)) return quizCache.get(quizMeta.id);
    const res = await fetch(`${quizMeta.file}?t=${Date.now()}`);
    if (!res.ok) throw new Error(`Failed to load ${quizMeta.file}`);
    const quiz = normalizeQuiz(await res.json());
    quizCache.set(quizMeta.id, quiz);
    return quiz;
  }

  async function preloadAllQuizzes() {
    const tasks = [];
    for (const ch of course.chapters) {
      for (const qm of ch.quizzes) {
        tasks.push(loadQuizFile(qm).catch(() => null));
      }
    }
    await Promise.all(tasks);
  }

  function countCheckKeys(quiz) {
    let total = 0;
    for (const item of quiz.items || []) {
      total += item.type === 'figure' ? (item.labels?.length || 0) : 1;
    }
    return total;
  }

  function renderHome() {
    root.innerHTML = '';
    const progress = loadCourseProgress(course.id);

    // Hero Banner
    const hero = document.createElement('section');
    hero.className = 'hero-banner';

    const heroLeft = document.createElement('div');
    const metaRow = document.createElement('div');
    metaRow.className = 'hero-meta';
    if (course.code) {
      const p1 = document.createElement('span');
      p1.className = 'hero-pill';
      p1.textContent = course.code;
      metaRow.appendChild(p1);
    }
    if (course.term) {
      const p2 = document.createElement('span');
      p2.className = 'hero-pill';
      p2.textContent = course.term;
      metaRow.appendChild(p2);
    }
    const chPill = document.createElement('span');
    chPill.className = 'hero-pill';
    chPill.textContent = `${course.chapters.length} Chapter${course.chapters.length === 1 ? '' : 's'}`;
    metaRow.appendChild(chPill);

    const h1 = document.createElement('h1');
    h1.textContent = course.title;

    const desc = document.createElement('p');
    desc.textContent =
      course.description ||
      'Practice figures and key concepts at your own pace. Start with Drag/Tap Recognition, then level up to Recall.';

    heroLeft.append(metaRow, h1, desc);

    const heroRight = document.createElement('div');
    heroRight.className = 'hero-cta-group';

    const multiBtn = document.createElement('button');
    multiBtn.type = 'button';
    multiBtn.className = 'btn btn-hero btn-lg';
    multiBtn.textContent = 'Multi-Chapter Review';
    multiBtn.addEventListener('click', openReviewBuilder);

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'btn btn-sm';
    resetBtn.style.background = 'rgba(255,255,255,0.12)';
    resetBtn.style.color = '#fff';
    resetBtn.style.borderColor = 'rgba(255,255,255,0.3)';
    resetBtn.textContent = 'Reset Local Progress';
    resetBtn.addEventListener('click', () => {
      if (confirm('Clear your saved practice progress on this device?')) {
        resetCourseProgress(course.id);
        renderHome();
      }
    });

    heroRight.append(multiBtn, resetBtn);
    hero.append(heroLeft, heroRight);
    root.appendChild(hero);

    // Chapters & Quiz Cards
    const stack = document.createElement('div');
    stack.className = 'chapters-stack';

    for (const ch of course.chapters) {
      const sec = document.createElement('section');
      sec.className = 'chapter-section';

      const headingRow = document.createElement('div');
      headingRow.className = 'chapter-heading-row';

      const leftH = document.createElement('div');
      const chTag = document.createElement('div');
      chTag.className = 'chapter-label';
      chTag.textContent = `Chapter ${ch.number}`;
      const chTitle = document.createElement('h2');
      chTitle.textContent = ch.title;
      leftH.append(chTag, chTitle);

      if (ch.quizzes.length > 1) {
        const chReviewBtn = document.createElement('button');
        chReviewBtn.type = 'button';
        chReviewBtn.className = 'btn btn-soft btn-sm';
        chReviewBtn.textContent = `Review All Chapter ${ch.number}`;
        chReviewBtn.addEventListener('click', () => launchChapterReview([ch.id]));
        headingRow.append(leftH, chReviewBtn);
      } else {
        headingRow.append(leftH);
      }

      sec.appendChild(headingRow);

      const grid = document.createElement('div');
      grid.className = 'quiz-grid';

      for (const qm of ch.quizzes) {
        const loaded = quizCache.get(qm.id);
        const totalKeys = loaded ? countCheckKeys(loaded) : 0;
        const stats = getQuizMasteryStats(progress, qm.id, totalKeys);
        const figCount = loaded
          ? loaded.items.filter((i) => i.type === 'figure').length
          : qm.figureCount;
        const qCount = loaded
          ? loaded.items.filter((i) => i.type !== 'figure').length
          : qm.itemCount != null && figCount != null
            ? Math.max(0, qm.itemCount - figCount)
            : qm.itemCount;

        const card = document.createElement('article');
        card.className = 'quiz-card';

        const top = document.createElement('div');
        top.className = 'quiz-card-top';
        const qTitle = document.createElement('div');
        qTitle.className = 'quiz-card-title';
        qTitle.textContent = qm.title;
        top.appendChild(qTitle);

        if (stats.percent > 0) {
          const mBadge = document.createElement('span');
          mBadge.className = `badge tabular${stats.percent >= 85 ? ' badge-success' : ' badge-accent'}`;
          mBadge.textContent = `${stats.percent}% mastered`;
          top.appendChild(mBadge);
        }

        const qDesc = document.createElement('p');
        qDesc.className = 'quiz-card-desc';
        qDesc.textContent = qm.description || 'Self-test practice set.';

        const badges = document.createElement('div');
        badges.className = 'quiz-card-badges';
        if (figCount > 0) {
          const b = document.createElement('span');
          b.className = 'badge badge-accent';
          b.textContent = `${figCount} Figure${figCount === 1 ? '' : 's'}`;
          badges.appendChild(b);
        }
        if (qCount > 0) {
          const b = document.createElement('span');
          b.className = 'badge';
          b.textContent = `${qCount} Question${qCount === 1 ? '' : 's'}`;
          badges.appendChild(b);
        }

        const track = document.createElement('div');
        track.className = 'progress-track';
        const fill = document.createElement('div');
        fill.className = 'progress-fill';
        fill.style.width = `${stats.percent}%`;
        track.appendChild(fill);

        const footer = document.createElement('div');
        footer.className = 'quiz-card-footer';

        const startBtn = document.createElement('button');
        startBtn.type = 'button';
        startBtn.className = 'btn btn-primary btn-sm';
        startBtn.textContent = 'Start Practice';
        startBtn.addEventListener('click', () => startSingleQuiz(ch, qm, 'label'));

        const recallBtn = document.createElement('button');
        recallBtn.type = 'button';
        recallBtn.className = 'btn btn-ghost btn-sm';
        recallBtn.textContent = 'Recall Mode';
        recallBtn.addEventListener('click', () => startSingleQuiz(ch, qm, 'recall'));

        footer.append(startBtn, recallBtn);
        card.append(top, qDesc, badges, track, footer);
        grid.appendChild(card);
      }

      sec.appendChild(grid);
      stack.appendChild(sec);
    }

    root.appendChild(stack);
  }

  async function startSingleQuiz(chapter, quizMeta, figureMode = 'label') {
    const quiz = await loadQuizFile(quizMeta);
    const entries = quiz.items.map((item) => ({
      quizId: quiz.id,
      chapterTitle: `Chapter ${chapter.number}: ${chapter.title}`,
      item,
    }));

    mountQuizSession(root, {
      course,
      title: quiz.title,
      entries,
      shuffleItems: quiz.shuffleQuestions !== false,
      initialFigureMode: figureMode,
      persistProgress: true,
      onExit: renderHome,
    });
  }

  async function launchChapterReview(chapterIds, opts = {}) {
    await preloadAllQuizzes();
    const progress = loadCourseProgress(course.id);
    const filterType = opts.filterType || 'all'; // 'all' | 'figures' | 'questions' | 'unmastered'
    const figureMode = opts.figureMode || 'label';
    const limit = Number(opts.limit) || 0;

    let entries = [];
    for (const ch of course.chapters) {
      if (!chapterIds.includes(ch.id)) continue;
      for (const qm of ch.quizzes) {
        const quiz = quizCache.get(qm.id);
        if (!quiz) continue;
        const qProg = progress.quizzes?.[quiz.id]?.items || {};

        for (const item of quiz.items) {
          if (filterType === 'figures' && item.type !== 'figure') continue;
          if (filterType === 'questions' && item.type === 'figure') continue;

          if (filterType === 'unmastered') {
            if (item.type === 'figure') {
              const unmasteredLabels = item.labels
                .filter((lbl) => !qProg[`${item.id}:${lbl.id}`]?.mastered)
                .map((lbl) => lbl.id);
              if (unmasteredLabels.length === 0) continue;
              entries.push({
                quizId: quiz.id,
                chapterTitle: `Ch. ${ch.number} — ${quiz.title}`,
                item,
                onlyLabelIds: unmasteredLabels,
              });
              continue;
            } else if (qProg[item.id]?.mastered) {
              continue;
            }
          }

          entries.push({
            quizId: quiz.id,
            chapterTitle: `Ch. ${ch.number} — ${quiz.title}`,
            item,
          });
        }
      }
    }

    if (!entries.length) {
      alert('No matching items found for that selection (great job if everything is already mastered!).');
      return;
    }

    entries = shuffleArray(entries);
    if (limit > 0 && entries.length > limit) {
      entries = entries.slice(0, limit);
    }

    const chNums = course.chapters
      .filter((c) => chapterIds.includes(c.id))
      .map((c) => c.number);
    const label =
      chNums.length === course.chapters.length
        ? 'All Chapters Review'
        : `Chapters ${chNums.join(', ')} Review`;

    mountQuizSession(root, {
      course,
      title: label,
      entries,
      shuffleItems: true,
      initialFigureMode: figureMode,
      persistProgress: true,
      onExit: renderHome,
    });
  }

  async function openReviewBuilder() {
    if (!reviewDialog) return;
    await preloadAllQuizzes();

    const listEl = document.getElementById('review-chapters-list');
    listEl.innerHTML = '';

    for (const ch of course.chapters) {
      const row = document.createElement('label');
      row.className = 'review-chapter-item';
      row.style.cursor = 'pointer';

      const top = document.createElement('div');
      top.className = 'checkbox-row';

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.value = ch.id;
      cb.checked = true;

      const text = document.createElement('span');
      text.style.fontWeight = '700';
      text.textContent = `Chapter ${ch.number}: ${ch.title}`;

      const itemTotal = ch.quizzes.reduce((sum, qm) => {
        const q = quizCache.get(qm.id);
        return sum + (q ? q.items.length : 0);
      }, 0);

      const badge = document.createElement('span');
      badge.className = 'badge tabular';
      badge.style.marginLeft = 'auto';
      badge.textContent = `${itemTotal} item${itemTotal === 1 ? '' : 's'}`;

      top.append(cb, text, badge);
      row.appendChild(top);
      listEl.appendChild(row);
    }

    reviewDialog.showModal();
  }

  if (reviewBtnTop) {
    reviewBtnTop.addEventListener('click', openReviewBuilder);
  }

  const startReviewForm = document.getElementById('review-builder-form');
  if (startReviewForm) {
    startReviewForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const checkedIds = Array.from(
        document.querySelectorAll('#review-chapters-list input[type="checkbox"]:checked')
      ).map((cb) => cb.value);

      if (!checkedIds.length) {
        alert('Select at least one chapter to review.');
        return;
      }

      const filterType = document.getElementById('review-filter-type').value;
      const figureMode = document.getElementById('review-figure-mode').value;
      const limit = Number(document.getElementById('review-limit').value) || 0;

      reviewDialog.close();
      launchChapterReview(checkedIds, { filterType, figureMode, limit });
    });
  }

  const closeReviewBtn = document.getElementById('close-review-modal');
  if (closeReviewBtn && reviewDialog) {
    closeReviewBtn.addEventListener('click', () => reviewDialog.close());
  }

  await preloadAllQuizzes();
  renderHome();
}

// Only auto-bootstrap on index.html (not when imported by Studio)
if (document.getElementById('student-app')) {
  initStudentApp();
}
