/**
 * Standard (Non-Figure) Question Runner:
 * - Multiple Choice (respects per-question shuffleOptions flag!)
 * - Short Answer (fuzzy spelling + aliases)
 * - Matching (mobile-friendly randomized selectors)
 */

import { evaluateTypedAnswer } from '../shared/fuzzy.js';
import { shuffleArray } from '../shared/random.js';

export function renderQuestionRunner(container, { item, onComplete }) {
  container.innerHTML = '';
  const card = document.createElement('div');
  card.className = 'question-card';

  const typeBadge = document.createElement('span');
  typeBadge.className = 'badge badge-accent';
  typeBadge.style.alignSelf = 'flex-start';
  typeBadge.textContent =
    item.type === 'mcq'
      ? 'Multiple Choice'
      : item.type === 'short-answer'
        ? 'Recall / Short Answer'
        : 'Matching';

  const promptEl = document.createElement('div');
  promptEl.className = 'question-prompt';
  promptEl.textContent = item.prompt || 'Answer the question below.';

  card.append(typeBadge, promptEl);
  container.appendChild(card);

  let cleanup = () => {};

  if (item.type === 'mcq') {
    cleanup = mountMcq(card, item, onComplete);
  } else if (item.type === 'short-answer') {
    cleanup = mountShortAnswer(card, item, onComplete);
  } else if (item.type === 'matching') {
    cleanup = mountMatching(card, item, onComplete);
  }

  return {
    destroy() {
      cleanup();
    },
  };
}

function mountMcq(card, item, onComplete) {
  const options = item.shuffleOptions !== false ? shuffleArray(item.options) : [...item.options];
  let answered = false;

  const list = document.createElement('div');
  list.className = 'mcq-options';

  const feedbackSlot = document.createElement('div');
  card.append(list, feedbackSlot);

  const buttons = options.map((opt, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mcq-option';

    const key = document.createElement('span');
    key.className = 'mcq-key';
    key.textContent = String.fromCharCode(65 + idx);

    const txt = document.createElement('span');
    txt.textContent = opt.text;

    btn.append(key, txt);
    btn.addEventListener('click', () => choose(opt, btn));
    list.appendChild(btn);
    return { opt, btn };
  });

  function choose(selectedOpt, clickedBtn) {
    if (answered) return;
    answered = true;
    const isCorrect = selectedOpt.id === item.correctOptionId;

    for (const { opt, btn } of buttons) {
      btn.disabled = true;
      if (opt.id === item.correctOptionId) btn.classList.add('is-correct');
      else if (btn === clickedBtn && !isCorrect) btn.classList.add('is-wrong');
    }

    const fb = document.createElement('div');
    fb.className = `feedback-box is-${isCorrect ? 'correct' : 'wrong'}`;
    fb.setAttribute('aria-live', 'polite');

    const strong = document.createElement('strong');
    const correctText = options.find((o) => o.id === item.correctOptionId)?.text || '';
    strong.textContent = isCorrect ? 'Correct!' : `Not quite — correct answer: ${correctText}`;
    fb.appendChild(strong);

    if (item.explanation) {
      const exp = document.createElement('span');
      exp.style.fontSize = '0.88rem';
      exp.textContent = item.explanation;
      fb.appendChild(exp);
    }
    feedbackSlot.innerHTML = '';
    feedbackSlot.appendChild(fb);

    if (onComplete) onComplete({ wasCorrect: isCorrect });
  }

  const onKey = (e) => {
    if (answered || e.target.closest('input, textarea, select')) return;
    const idx = Number(e.key) - 1;
    if (idx >= 0 && idx < buttons.length) {
      choose(buttons[idx].opt, buttons[idx].btn);
    }
  };
  window.addEventListener('keydown', onKey);
  return () => window.removeEventListener('keydown', onKey);
}

function mountShortAnswer(card, item, onComplete) {
  let completed = false;
  let hadMistake = false;

  const form = document.createElement('form');
  form.className = 'recall-form';

  const row = document.createElement('div');
  row.className = 'recall-input-row';

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'input';
  input.placeholder = 'Type your answer...';
  input.autocomplete = 'off';

  const checkBtn = document.createElement('button');
  checkBtn.type = 'submit';
  checkBtn.className = 'btn btn-primary';
  checkBtn.textContent = 'Check Answer';

  row.append(input, checkBtn);

  const helpers = document.createElement('div');
  helpers.style.display = 'flex';
  helpers.style.gap = '8px';
  helpers.style.flexWrap = 'wrap';

  if (item.hint) {
    const hintBtn = document.createElement('button');
    hintBtn.type = 'button';
    hintBtn.className = 'btn btn-ghost btn-sm';
    hintBtn.textContent = 'Show Hint';
    hintBtn.addEventListener('click', () => {
      showFeedback('close', `Hint: ${item.hint}`);
      hintBtn.disabled = true;
    });
    helpers.appendChild(hintBtn);
  }

  const revealBtn = document.createElement('button');
  revealBtn.type = 'button';
  revealBtn.className = 'btn btn-ghost btn-sm';
  revealBtn.textContent = 'Show Answer';
  revealBtn.addEventListener('click', () => {
    if (completed) return;
    completed = true;
    input.disabled = true;
    checkBtn.disabled = true;
    revealBtn.disabled = true;
    showFeedback('wrong', `Answer: ${item.answer}`, item.explanation);
    if (onComplete) onComplete({ wasCorrect: false });
  });
  helpers.appendChild(revealBtn);

  const feedbackSlot = document.createElement('div');
  form.append(row, helpers, feedbackSlot);
  card.appendChild(form);

  function showFeedback(kind, title, note = '') {
    feedbackSlot.innerHTML = '';
    const fb = document.createElement('div');
    fb.className = `feedback-box is-${kind}`;
    fb.setAttribute('aria-live', 'polite');
    const strong = document.createElement('strong');
    strong.textContent = title;
    fb.appendChild(strong);
    if (note) {
      const span = document.createElement('span');
      span.style.fontSize = '0.88rem';
      span.textContent = note;
      fb.appendChild(span);
    }
    feedbackSlot.appendChild(fb);
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (completed) return;
    const res = evaluateTypedAnswer(input.value, item.answer, item.aliases);
    if (res.status === 'empty') return;

    if (res.correct) {
      completed = true;
      input.disabled = true;
      checkBtn.disabled = true;
      revealBtn.disabled = true;
      showFeedback(res.status === 'close' ? 'close' : 'correct', res.message, item.explanation);
      if (onComplete) onComplete({ wasCorrect: !hadMistake });
    } else {
      hadMistake = true;
      showFeedback('wrong', res.message, item.hint ? `Hint: ${item.hint}` : '');
    }
  });

  setTimeout(() => input.focus(), 20);
  return () => {};
}

function mountMatching(card, item, onComplete) {
  const pairs = shuffleArray(item.pairs || []);
  const definitions = shuffleArray(pairs.map((p) => p.definition));
  let checked = false;

  const rowsWrap = document.createElement('div');
  rowsWrap.className = 'matching-rows';

  const rowRefs = pairs.map((pair) => {
    const row = document.createElement('div');
    row.className = 'matching-row';

    const term = document.createElement('strong');
    term.textContent = pair.term;

    const sel = document.createElement('select');
    sel.className = 'select';
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Select matching description...';
    sel.appendChild(placeholder);

    for (const def of definitions) {
      const opt = document.createElement('option');
      opt.value = def;
      opt.textContent = def;
      sel.appendChild(opt);
    }

    row.append(term, sel);
    rowsWrap.appendChild(row);
    return { pair, row, sel };
  });

  const actionRow = document.createElement('div');
  actionRow.style.display = 'flex';
  actionRow.style.gap = '10px';
  actionRow.style.flexWrap = 'wrap';

  const checkBtn = document.createElement('button');
  checkBtn.type = 'button';
  checkBtn.className = 'btn btn-primary';
  checkBtn.textContent = 'Check Matches';

  const feedbackSlot = document.createElement('div');
  actionRow.appendChild(checkBtn);
  card.append(rowsWrap, actionRow, feedbackSlot);

  checkBtn.addEventListener('click', () => {
    if (checked) return;
    let correctCount = 0;
    for (const { pair, row, sel } of rowRefs) {
      const ok = sel.value === pair.definition;
      if (ok) correctCount += 1;
      row.classList.remove('is-correct', 'is-wrong');
      row.classList.add(ok ? 'is-correct' : 'is-wrong');
      sel.disabled = true;
    }
    checked = true;
    checkBtn.disabled = true;

    const allRight = correctCount === rowRefs.length;
    const fb = document.createElement('div');
    fb.className = `feedback-box is-${allRight ? 'correct' : 'wrong'}`;
    const strong = document.createElement('strong');
    strong.textContent = allRight
      ? `All ${correctCount} matches correct!`
      : `${correctCount} of ${rowRefs.length} correct.`;
    fb.appendChild(strong);

    if (!allRight) {
      for (const { pair, sel } of rowRefs) {
        if (sel.value !== pair.definition) {
          const fix = document.createElement('span');
          fix.style.fontSize = '0.84rem';
          fix.textContent = `${pair.term} → ${pair.definition}`;
          fb.appendChild(fix);
        }
      }
    } else if (item.explanation) {
      const exp = document.createElement('span');
      exp.style.fontSize = '0.86rem';
      exp.textContent = item.explanation;
      fb.appendChild(exp);
    }

    feedbackSlot.innerHTML = '';
    feedbackSlot.appendChild(fb);
    if (onComplete) onComplete({ wasCorrect: allRight });
  });

  return () => {};
}
