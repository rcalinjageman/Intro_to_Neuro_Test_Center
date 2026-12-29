/**
 * Standard (Non-Figure) Question Editor for Instructor Studio.
 * Supports MCQ (with smart auto-lock for "All of the above" shuffling),
 * Short-Answer (with fuzzy aliases), and Matching questions.
 */

import { makeId, shouldLockOptionShuffle } from '../shared/schema.js';

export function renderQuestionEditor(container, { item, onChange }) {
  container.innerHTML = '';

  const card = document.createElement('div');
  card.style.display = 'flex';
  card.style.flexDirection = 'column';
  card.style.gap = '14px';

  // Question prompt
  const promptField = document.createElement('div');
  promptField.className = 'field';
  const pLbl = document.createElement('label');
  pLbl.textContent = 'Question Prompt';
  const pTa = document.createElement('textarea');
  pTa.className = 'textarea';
  pTa.value = item.prompt || '';
  pTa.placeholder = 'Enter the question students will see...';
  pTa.addEventListener('input', () => {
    item.prompt = pTa.value;
    onChange();
  });
  promptField.append(pLbl, pTa);
  card.appendChild(promptField);

  if (item.type === 'mcq') {
    const shuffleNote = document.createElement('div');
    shuffleNote.className = 'field-hint';

    const shuffleLabel = document.createElement('label');
    shuffleLabel.className = 'checkbox-row';
    const shuffleCb = document.createElement('input');
    shuffleCb.type = 'checkbox';
    shuffleCb.checked = item.shuffleOptions !== false;
    shuffleCb.addEventListener('change', () => {
      item.shuffleOptions = shuffleCb.checked;
      onChange();
    });
    const shuffleTxt = document.createElement('span');
    shuffleTxt.textContent = 'Randomize answer choice order (turn off for "All of the above")';
    shuffleLabel.append(shuffleCb, shuffleTxt);

    const optContainer = document.createElement('div');
    optContainer.style.display = 'flex';
    optContainer.style.flexDirection = 'column';
    optContainer.style.gap = '8px';

    function checkAutoLockNotice() {
      const detected = shouldLockOptionShuffle(item.options);
      if (detected && item.shuffleOptions !== false) {
        item.shuffleOptions = false;
        shuffleCb.checked = false;
        onChange();
      }
      shuffleNote.textContent = detected
        ? 'Detected an order-dependent option (e.g., "All of the above") — choice randomization was automatically turned off.'
        : '';
    }

    function renderOptions() {
      optContainer.innerHTML = '';
      item.options.forEach((opt, idx) => {
        const row = document.createElement('div');
        row.style.display = 'flex';
        row.style.alignItems = 'center';
        row.style.gap = '8px';

        const radio = document.createElement('input');
        radio.type = 'radio';
        radio.name = `correct-${item.id}`;
        radio.checked = item.correctOptionId === opt.id;
        radio.title = 'Mark as correct answer';
        radio.style.width = '18px';
        radio.style.height = '18px';
        radio.style.accentColor = 'var(--success)';
        radio.addEventListener('change', () => {
          item.correctOptionId = opt.id;
          onChange();
        });

        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'input';
        input.value = opt.text;
        input.placeholder = `Option ${String.fromCharCode(65 + idx)}`;
        input.addEventListener('input', () => {
          opt.text = input.value;
          checkAutoLockNotice();
          onChange();
        });

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn btn-ghost btn-sm';
        delBtn.textContent = '✕';
        delBtn.disabled = item.options.length <= 2;
        delBtn.addEventListener('click', () => {
          item.options = item.options.filter((o) => o.id !== opt.id);
          if (item.correctOptionId === opt.id) {
            item.correctOptionId = item.options[0]?.id || '';
          }
          onChange();
          renderOptions();
        });

        row.append(radio, input, delBtn);
        optContainer.appendChild(row);
      });
    }

    const addOptBtn = document.createElement('button');
    addOptBtn.type = 'button';
    addOptBtn.className = 'btn btn-sm';
    addOptBtn.style.alignSelf = 'flex-start';
    addOptBtn.textContent = '+ Add Option';
    addOptBtn.addEventListener('click', () => {
      item.options.push({ id: makeId('opt'), text: '' });
      onChange();
      renderOptions();
    });

    renderOptions();
    checkAutoLockNotice();

    const optHeading = document.createElement('label');
    optHeading.style.fontSize = '0.84rem';
    optHeading.style.fontWeight = '600';
    optHeading.textContent = 'Answer Choices (select the radio button for the correct answer)';

    card.append(optHeading, optContainer, addOptBtn, shuffleLabel, shuffleNote);
  }

  if (item.type === 'short-answer') {
    const grid = document.createElement('div');
    grid.className = 'editor-grid-2';

    grid.append(
      makeInput('Primary Correct Answer', item.answer, (v) => {
        item.answer = v;
        onChange();
      }, 'e.g., Cerebrospinal fluid'),
      makeInput('Accepted Synonyms / Abbreviations (comma-separated)', (item.aliases || []).join(', '), (v) => {
        item.aliases = v.split(',').map((s) => s.trim()).filter(Boolean);
        onChange();
      }, 'e.g., CSF')
    );

    card.append(
      grid,
      makeInput('Hint (optional)', item.hint || '', (v) => {
        item.hint = v;
        onChange();
      }, 'Optional nudge if student gets stuck')
    );
  }

  if (item.type === 'matching') {
    const pairsWrap = document.createElement('div');
    pairsWrap.style.display = 'flex';
    pairsWrap.style.flexDirection = 'column';
    pairsWrap.style.gap = '8px';

    function renderPairs() {
      pairsWrap.innerHTML = '';
      item.pairs.forEach((pair, idx) => {
        const row = document.createElement('div');
        row.style.display = 'grid';
        row.style.gridTemplateColumns = '1fr 1.5fr auto';
        row.style.gap = '8px';

        const termIn = document.createElement('input');
        termIn.type = 'text';
        termIn.className = 'input';
        termIn.value = pair.term;
        termIn.placeholder = `Term ${idx + 1}`;
        termIn.addEventListener('input', () => {
          pair.term = termIn.value;
          onChange();
        });

        const defIn = document.createElement('input');
        defIn.type = 'text';
        defIn.className = 'input';
        defIn.value = pair.definition;
        defIn.placeholder = `Matching description ${idx + 1}`;
        defIn.addEventListener('input', () => {
          pair.definition = defIn.value;
          onChange();
        });

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn btn-ghost btn-sm';
        delBtn.textContent = '✕';
        delBtn.disabled = item.pairs.length <= 2;
        delBtn.addEventListener('click', () => {
          item.pairs = item.pairs.filter((p) => p.id !== pair.id);
          onChange();
          renderPairs();
        });

        row.append(termIn, defIn, delBtn);
        pairsWrap.appendChild(row);
      });
    }

    const addPairBtn = document.createElement('button');
    addPairBtn.type = 'button';
    addPairBtn.className = 'btn btn-sm';
    addPairBtn.style.alignSelf = 'flex-start';
    addPairBtn.textContent = '+ Add Pair';
    addPairBtn.addEventListener('click', () => {
      item.pairs.push({ id: makeId('pair'), term: '', definition: '' });
      onChange();
      renderPairs();
    });

    renderPairs();
    card.append(pairsWrap, addPairBtn);
  }

  // Explanation (all standard question types)
  const expField = document.createElement('div');
  expField.className = 'field';
  const expLbl = document.createElement('label');
  expLbl.textContent = 'Study Explanation (optional — shown after answering)';
  const expTa = document.createElement('textarea');
  expTa.className = 'textarea';
  expTa.style.minHeight = '64px';
  expTa.value = item.explanation || '';
  expTa.placeholder = 'Brief rationale to help students understand why this answer is right...';
  expTa.addEventListener('input', () => {
    item.explanation = expTa.value;
    onChange();
  });
  expField.append(expLbl, expTa);
  card.appendChild(expField);

  container.appendChild(card);
}

function makeInput(labelText, val, onInput, placeholder = '') {
  const wrap = document.createElement('div');
  wrap.className = 'field';
  const lbl = document.createElement('label');
  lbl.textContent = labelText;
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'input';
  input.value = val || '';
  input.placeholder = placeholder;
  input.addEventListener('input', () => onInput(input.value));
  wrap.append(lbl, input);
  return wrap;
}
