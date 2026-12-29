/**
 * Interactive Figure Self-Testing Runner.
 * Supports 4 study modes on any labeled figure:
 *   1. Explore (tap/click masks to peek & study)
 *   2. Labeling (Drag & Drop + Tap-to-Match, handles duplicate multi-panel labels cleanly)
 *   3. Multiple Choice (deduplicated distractors + auto-pan on dense figures)
 *   4. Recall (fuzzy-matched fill-in-the-blank with spelling feedback)
 */

import { FigureViewport } from '../shared/figure-viewport.js';
import { evaluateTypedAnswer, normalizeAnswer } from '../shared/fuzzy.js';
import { buildFigureMcqChoices, groupUniqueLabels, shuffleArray } from '../shared/random.js';
import { resolveAttribution } from '../shared/schema.js';

export const FIGURE_MODES = [
  { id: 'explore', label: 'Explore' },
  { id: 'label', label: 'Drag / Tap Labels' },
  { id: 'mcq', label: 'Multiple Choice' },
  { id: 'recall', label: 'Recall (Type)' },
];

export function renderFigureRunner(container, {
  item,
  imageUrl,
  attributionPresets = [],
  initialMode = 'label',
  onlyLabelIds = null,
  extraDistractorPool = [],
  onLabelResult = null,
  onComplete = null,
}) {
  container.innerHTML = '';

  const activeLabels = onlyLabelIds && onlyLabelIds.length
    ? item.labels.filter((l) => onlyLabelIds.includes(l.id))
    : item.labels;

  const state = {
    mode: initialMode,
    revealedIds: new Set(),
    solvedIds: new Set(),
    closeIds: new Set(),
    missedIds: new Set(),
    attemptedIds: new Set(),
    selectedChipKey: null,
    selectedMaskId: null,
    // Sequential queue for MCQ and Recall modes
    queue: [],
    queueIdx: 0,
    currentAnswered: false,
    currentChoices: [],
    lastFeedback: null,
    hintShown: false,
  };

  let viewport = null;
  let keyHandler = null;

  // Root layout
  const topBar = document.createElement('div');
  topBar.style.display = 'flex';
  topBar.style.alignItems = 'center';
  topBar.style.justifyContent = 'space-between';
  topBar.style.flexWrap = 'wrap';
  topBar.style.gap = '10px';
  topBar.style.marginBottom = '14px';

  const titleWrap = document.createElement('div');
  const h2 = document.createElement('h2');
  h2.textContent = item.title || 'Figure Self-Test';
  h2.style.fontSize = '1.2rem';
  const promptP = document.createElement('p');
  promptP.textContent = item.prompt || 'Identify the labeled structures on this figure.';
  promptP.style.fontSize = '0.9rem';
  promptP.style.color = 'var(--ink-muted)';
  titleWrap.append(h2, promptP);

  const modeTabs = document.createElement('div');
  modeTabs.className = 'mode-tabs';
  modeTabs.setAttribute('role', 'tablist');
  for (const m of FIGURE_MODES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mode-tab';
    btn.dataset.mode = m.id;
    btn.setAttribute('role', 'tab');
    btn.textContent = m.label;
    btn.addEventListener('click', () => switchMode(m.id));
    modeTabs.appendChild(btn);
  }
  topBar.append(titleWrap, modeTabs);
  container.appendChild(topBar);

  // Split workspace: figure left, controls right
  const layout = document.createElement('div');
  layout.className = 'figure-runner-layout';

  // Left: Figure Card with zoom/pan viewport + CC attribution bar
  const figureCard = document.createElement('div');
  figureCard.className = 'figure-card';

  const vpEl = document.createElement('div');
  vpEl.className = 'figure-viewport';

  const controlsEl = document.createElement('div');
  controlsEl.className = 'viewport-controls';
  const zoomOutBtn = document.createElement('button');
  zoomOutBtn.type = 'button';
  zoomOutBtn.title = 'Zoom out';
  zoomOutBtn.setAttribute('aria-label', 'Zoom out');
  zoomOutBtn.textContent = '−';

  const zoomLabel = document.createElement('span');
  zoomLabel.className = 'zoom-indicator tabular';
  zoomLabel.textContent = '100%';

  const zoomInBtn = document.createElement('button');
  zoomInBtn.type = 'button';
  zoomInBtn.title = 'Zoom in';
  zoomInBtn.setAttribute('aria-label', 'Zoom in');
  zoomInBtn.textContent = '+';

  const fitBtn = document.createElement('button');
  fitBtn.type = 'button';
  fitBtn.title = 'Reset zoom';
  fitBtn.textContent = 'Fit';

  controlsEl.append(zoomOutBtn, zoomLabel, zoomInBtn, fitBtn);

  const stageEl = document.createElement('div');
  stageEl.className = 'figure-stage';

  const imgEl = document.createElement('img');
  imgEl.className = 'figure-img';
  imgEl.alt = item.title || 'Course figure';
  imgEl.src = imageUrl || item.image;
  imgEl.draggable = false;

  const overlayEl = document.createElement('div');
  overlayEl.className = 'figure-overlay';

  stageEl.append(imgEl, overlayEl);
  vpEl.append(controlsEl, stageEl);
  figureCard.appendChild(vpEl);

  // Attribution footer
  const attr = resolveAttribution(item.attribution, attributionPresets);
  if (attr.hasAny) {
    const attrBar = document.createElement('div');
    attrBar.className = 'attribution-bar';

    const attrText = document.createElement('div');
    attrText.className = 'attribution-text';
    const pieces = [];
    if (attr.figureTitle) pieces.push(attr.figureTitle);
    if (attr.citation) pieces.push(attr.citation);
    attrText.textContent = pieces.join(' — ') || 'Figure attribution';

    const attrLinks = document.createElement('div');
    attrLinks.style.display = 'flex';
    attrLinks.style.alignItems = 'center';
    attrLinks.style.gap = '8px';

    if (attr.license) {
      if (attr.licenseUrl) {
        const licLink = document.createElement('a');
        licLink.href = attr.licenseUrl;
        licLink.target = '_blank';
        licLink.rel = 'noopener noreferrer';
        licLink.className = 'badge';
        licLink.textContent = attr.license;
        attrLinks.appendChild(licLink);
      } else {
        const licSpan = document.createElement('span');
        licSpan.className = 'badge';
        licSpan.textContent = attr.license;
        attrLinks.appendChild(licSpan);
      }
    }

    if (attr.sourceUrl) {
      const srcLink = document.createElement('a');
      srcLink.href = attr.sourceUrl;
      srcLink.target = '_blank';
      srcLink.rel = 'noopener noreferrer';
      srcLink.textContent = 'Source ↗';
      attrLinks.appendChild(srcLink);
    }

    attrBar.append(attrText, attrLinks);
    figureCard.appendChild(attrBar);
  }

  // Right: Side interaction panel
  const sidePanel = document.createElement('div');
  sidePanel.className = 'figure-panel-side';

  layout.append(figureCard, sidePanel);
  container.appendChild(layout);

  viewport = new FigureViewport(vpEl, stageEl, {
    onTransformChange: ({ scale }) => {
      zoomLabel.textContent = `${Math.round(scale * 100)}%`;
    },
  });

  zoomInBtn.addEventListener('click', () => viewport.zoomIn());
  zoomOutBtn.addEventListener('click', () => viewport.zoomOut());
  fitBtn.addEventListener('click', () => viewport.reset(true));

  function switchMode(nextMode) {
    state.mode = nextMode;
    state.revealedIds.clear();
    state.solvedIds.clear();
    state.closeIds.clear();
    state.missedIds.clear();
    state.attemptedIds.clear();
    state.selectedChipKey = null;
    state.selectedMaskId = null;
    state.queue = shuffleArray(activeLabels);
    state.queueIdx = 0;
    state.currentAnswered = false;
    state.lastFeedback = null;
    state.hintShown = false;

    for (const btn of modeTabs.querySelectorAll('.mode-tab')) {
      const isAct = btn.dataset.mode === nextMode;
      btn.classList.toggle('is-active', isAct);
      btn.setAttribute('aria-selected', String(isAct));
    }

    if (nextMode === 'mcq' && state.queue.length) {
      prepareMcqStep();
    } else if (nextMode === 'recall' && state.queue.length) {
      focusCurrentQueueBox();
    } else {
      viewport.reset(true);
    }

    renderAll();
  }

  function prepareMcqStep() {
    const current = state.queue[state.queueIdx];
    state.currentAnswered = false;
    state.lastFeedback = null;
    state.hintShown = false;
    if (current) {
      state.currentChoices = buildFigureMcqChoices(current, item.labels, 4, extraDistractorPool);
      focusCurrentQueueBox();
    }
  }

  function focusCurrentQueueBox() {
    const current = state.queue[state.queueIdx];
    if (current?.box) {
      // Allow DOM layout to settle before smooth focus
      requestAnimationFrame(() => viewport.focusBox(current.box, { autoZoomDense: true }));
    }
  }

  function recordOutcome(lbl, wasCorrect) {
    if (!state.attemptedIds.has(lbl.id)) {
      state.attemptedIds.add(lbl.id);
      if (!wasCorrect) state.missedIds.add(lbl.id);
      if (onLabelResult) {
        onLabelResult({
          itemId: item.id,
          labelId: lbl.id,
          labelText: lbl.text,
          wasCorrect,
          mode: state.mode,
        });
      }
    } else if (!wasCorrect) {
      state.missedIds.add(lbl.id);
    }
  }

  function flashWrongMask(maskId) {
    const el = overlayEl.querySelector(`[data-label-id="${CSS.escape(maskId)}"]`);
    if (!el) return;
    el.classList.remove('is-wrong-flash');
    void el.offsetWidth;
    el.classList.add('is-wrong-flash');
  }

  function attemptLabelPlacement(chipKey, chipText, maskId) {
    const targetLbl = activeLabels.find((l) => l.id === maskId);
    if (!targetLbl || state.solvedIds.has(maskId)) return;

    const targetKey = normalizeAnswer(targetLbl.text);
    if (chipKey === targetKey) {
      recordOutcome(targetLbl, true);
      state.solvedIds.add(maskId);
      state.selectedChipKey = null;
      state.selectedMaskId = null;
      state.lastFeedback = {
        type: 'correct',
        text: `Matched: ${targetLbl.text}`,
        note: targetLbl.note || '',
      };
      renderAll();
      if (state.solvedIds.size === activeLabels.length) {
        fireFigureRoundComplete();
      }
    } else {
      recordOutcome(targetLbl, false);
      state.lastFeedback = {
        type: 'wrong',
        text: `"${chipText}" doesn't go there. Try another spot!`,
        note: targetLbl.hint ? `Hint: ${targetLbl.hint}` : '',
      };
      renderSidePanel();
      flashWrongMask(maskId);
    }
  }

  function fireFigureRoundComplete() {
    // Allow student to see final green match before signaling completion
    if (onComplete) {
      onComplete({
        mode: state.mode,
        total: activeLabels.length,
        missedIds: Array.from(state.missedIds),
        missedTexts: activeLabels.filter((l) => state.missedIds.has(l.id)).map((l) => l.text),
      });
    }
  }

  function renderMasks() {
    overlayEl.innerHTML = '';

    // 1. Render non-quiz Cover / Hide masks first (seamless, non-interactive)
    for (const cov of item.covers || []) {
      const coverEl = document.createElement('div');
      coverEl.className = 'figure-cover';
      coverEl.setAttribute('aria-hidden', 'true');
      coverEl.style.left = `${cov.box.x * 100}%`;
      coverEl.style.top = `${cov.box.y * 100}%`;
      coverEl.style.width = `${cov.box.w * 100}%`;
      coverEl.style.height = `${cov.box.h * 100}%`;
      coverEl.style.backgroundColor = cov.fill || '#ffffff';
      overlayEl.appendChild(coverEl);
    }

    const isPinMode = item.interactionStyle === 'pin';
    const currentSequential = (state.mode === 'mcq' || state.mode === 'recall')
      ? state.queue[state.queueIdx]
      : null;

    activeLabels.forEach((lbl, idx) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.dataset.labelId = lbl.id;
      el.dataset.noPan = 'true';

      if (isPinMode && lbl.pin) {
        el.className = 'label-pin';
        el.style.left = `${lbl.pin.x * 100}%`;
        el.style.top = `${lbl.pin.y * 100}%`;
        el.textContent = String(idx + 1);
      } else {
        el.className = 'label-mask';
        el.style.left = `${lbl.box.x * 100}%`;
        el.style.top = `${lbl.box.y * 100}%`;
        el.style.width = `${lbl.box.w * 100}%`;
        el.style.height = `${lbl.box.h * 100}%`;

        const tag = document.createElement('span');
        tag.className = 'mask-tag';

        if (state.solvedIds.has(lbl.id)) {
          el.classList.add('is-solved');
          if (state.closeIds.has(lbl.id)) el.classList.add('is-close');
          tag.textContent = lbl.text;
        } else if (state.mode === 'explore' && state.revealedIds.has(lbl.id)) {
          el.classList.add('is-revealed');
          tag.textContent = '';
        } else if (currentSequential && currentSequential.id === lbl.id) {
          el.classList.add('is-active');
          tag.textContent = '?';
        } else if (state.mode === 'label' && state.selectedMaskId === lbl.id) {
          el.classList.add('is-active');
          tag.textContent = 'Target';
        } else {
          tag.textContent = item.maskStyle === 'numbered' ? String(idx + 1) : '•••';
        }
        el.appendChild(tag);
      }

      if (isPinMode) {
        if (state.solvedIds.has(lbl.id)) el.classList.add('is-solved');
        if (currentSequential && currentSequential.id === lbl.id) el.classList.add('is-active');
        if (state.mode === 'label' && state.selectedMaskId === lbl.id) el.classList.add('is-active');
      }

      el.setAttribute('aria-label', state.solvedIds.has(lbl.id) ? lbl.text : `Hidden label ${idx + 1}`);

      el.addEventListener('click', (e) => {
        e.stopPropagation();
        if (state.mode === 'explore') {
          if (state.revealedIds.has(lbl.id)) {
            state.revealedIds.delete(lbl.id);
          } else {
            state.revealedIds.add(lbl.id);
            state.lastFeedback = {
              type: 'correct',
              text: lbl.text,
              note: lbl.note || lbl.hint || '',
            };
          }
          renderAll();
        } else if (state.mode === 'label') {
          if (state.solvedIds.has(lbl.id)) return;
          if (state.selectedChipKey) {
            const group = groupUniqueLabels(activeLabels).find((g) => g.key === state.selectedChipKey);
            if (group) {
              attemptLabelPlacement(group.key, group.text, lbl.id);
            }
          } else {
            state.selectedMaskId = state.selectedMaskId === lbl.id ? null : lbl.id;
            renderAll();
          }
        }
      });

      overlayEl.appendChild(el);
    });
  }

  function startPointerChipDrag(e, chipGroup) {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const startX = e.clientX;
    const startY = e.clientY;
    let dragging = false;
    let ghost = null;
    let hoveredMask = null;

    const onMove = (ev) => {
      const dist = Math.hypot(ev.clientX - startX, ev.clientY - startY);
      if (!dragging && dist > 8) {
        dragging = true;
        ghost = document.createElement('div');
        ghost.className = 'drag-ghost';
        ghost.textContent = chipGroup.text;
        document.body.appendChild(ghost);
      }
      if (!dragging || !ghost) return;
      ghost.style.left = `${ev.clientX}px`;
      ghost.style.top = `${ev.clientY}px`;

      const hit = document.elementFromPoint(ev.clientX, ev.clientY);
      const mask = hit ? hit.closest('[data-label-id]') : null;
      if (hoveredMask && hoveredMask !== mask) {
        hoveredMask.classList.remove('is-drop-hover');
      }
      hoveredMask = mask;
      if (hoveredMask && !state.solvedIds.has(hoveredMask.dataset.labelId)) {
        hoveredMask.classList.add('is-drop-hover');
      }
    };

    const onUp = (ev) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);

      if (hoveredMask) hoveredMask.classList.remove('is-drop-hover');
      if (ghost) ghost.remove();

      if (dragging) {
        const hit = document.elementFromPoint(ev.clientX, ev.clientY);
        const mask = hit ? hit.closest('[data-label-id]') : null;
        if (mask && mask.dataset.labelId) {
          attemptLabelPlacement(chipGroup.key, chipGroup.text, mask.dataset.labelId);
        }
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  function renderSidePanel() {
    sidePanel.innerHTML = '';

    if (!activeLabels.length) {
      const empty = document.createElement('p');
      empty.textContent = 'This figure has no labels configured yet. Add labels in Instructor Studio.';
      sidePanel.appendChild(empty);
      return;
    }

    // 1. EXPLORE MODE
    if (state.mode === 'explore') {
      const head = document.createElement('div');
      head.style.display = 'flex';
      head.style.justifyContent = 'space-between';
      head.style.alignItems = 'center';
      head.style.gap = '8px';

      const h3 = document.createElement('h3');
      h3.textContent = 'Explore & Study';
      h3.style.fontSize = '1rem';

      const countBadge = document.createElement('span');
      countBadge.className = 'badge tabular';
      countBadge.textContent = `${state.revealedIds.size} / ${activeLabels.length} revealed`;
      head.append(h3, countBadge);

      const desc = document.createElement('p');
      desc.style.fontSize = '0.88rem';
      desc.style.color = 'var(--ink-muted)';
      desc.textContent = 'Tap any box on the figure to peek underneath, then switch to Drag / Tap Labels or Recall when ready.';

      const actions = document.createElement('div');
      actions.style.display = 'flex';
      actions.style.gap = '8px';
      actions.style.flexWrap = 'wrap';

      const revealAllBtn = document.createElement('button');
      revealAllBtn.type = 'button';
      revealAllBtn.className = 'btn btn-sm';
      revealAllBtn.textContent = 'Reveal All';
      revealAllBtn.addEventListener('click', () => {
        activeLabels.forEach((l) => state.revealedIds.add(l.id));
        renderAll();
      });

      const hideAllBtn = document.createElement('button');
      hideAllBtn.type = 'button';
      hideAllBtn.className = 'btn btn-sm';
      hideAllBtn.textContent = 'Hide All';
      hideAllBtn.addEventListener('click', () => {
        state.revealedIds.clear();
        state.lastFeedback = null;
        renderAll();
      });

      const startLabelBtn = document.createElement('button');
      startLabelBtn.type = 'button';
      startLabelBtn.className = 'btn btn-primary btn-sm';
      startLabelBtn.textContent = 'Start Labeling →';
      startLabelBtn.addEventListener('click', () => switchMode('label'));

      actions.append(revealAllBtn, hideAllBtn, startLabelBtn);
      sidePanel.append(head, desc, actions);

      if (state.lastFeedback) {
        sidePanel.appendChild(renderFeedbackBanner(state.lastFeedback));
      }
      return;
    }

    // 2. DRAG & DROP / TAP-TO-PLACE MODE
    if (state.mode === 'label') {
      const head = document.createElement('div');
      head.style.display = 'flex';
      head.style.justifyContent = 'space-between';
      head.style.alignItems = 'center';
      head.style.gap = '8px';

      const h3 = document.createElement('h3');
      h3.textContent = 'Match Labels to Figure';
      h3.style.fontSize = '1rem';

      const badge = document.createElement('span');
      badge.className = 'badge badge-accent tabular';
      badge.textContent = `${state.solvedIds.size} / ${activeLabels.length}`;
      head.append(h3, badge);

      const instr = document.createElement('p');
      instr.style.fontSize = '0.85rem';
      instr.style.color = 'var(--ink-muted)';
      instr.textContent = state.selectedMaskId
        ? 'Now tap the matching label chip below.'
        : state.selectedChipKey
          ? 'Now tap the matching box on the figure.'
          : 'Drag a label onto a box, or tap a label then tap its box (works great on phones & tablets).';

      sidePanel.append(head, instr);

      // Unique grouped chips (shuffled stably per mode entry via queue order)
      const grouped = groupUniqueLabels(state.queue);
      const bank = document.createElement('div');
      bank.className = 'word-bank';

      for (const grp of grouped) {
        const remaining = grp.labelIds.filter((id) => !state.solvedIds.has(id)).length;
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'label-chip';
        if (remaining === 0) {
          chip.classList.add('is-done');
          chip.disabled = true;
        } else if (state.selectedChipKey === grp.key) {
          chip.classList.add('is-selected');
        }

        const labelSpan = document.createElement('span');
        labelSpan.textContent = grp.text;
        chip.appendChild(labelSpan);

        if (grp.count > 1 && remaining > 0) {
          const countEl = document.createElement('span');
          countEl.className = 'chip-count tabular';
          countEl.textContent = `×${remaining}`;
          countEl.title = `Appears ${remaining} more time(s) on this figure`;
          chip.appendChild(countEl);
        }

        if (remaining > 0) {
          chip.addEventListener('pointerdown', (e) => {
            // Enable desktop/pen drag-and-drop while keeping tap-to-match clean
            if (e.pointerType !== 'touch') {
              startPointerChipDrag(e, grp);
            }
          });
          chip.addEventListener('click', () => {
            if (state.selectedMaskId) {
              attemptLabelPlacement(grp.key, grp.text, state.selectedMaskId);
            } else {
              state.selectedChipKey = state.selectedChipKey === grp.key ? null : grp.key;
              renderAll();
            }
          });
        }
        bank.appendChild(chip);
      }

      sidePanel.appendChild(bank);

      if (state.lastFeedback) {
        sidePanel.appendChild(renderFeedbackBanner(state.lastFeedback));
      }

      if (state.solvedIds.size === activeLabels.length) {
        sidePanel.appendChild(renderModeCompleteCard('label'));
      }
      return;
    }

    // 3. MULTIPLE CHOICE MODE
    if (state.mode === 'mcq') {
      const done = state.queueIdx >= state.queue.length;
      if (done) {
        sidePanel.appendChild(renderModeCompleteCard('mcq'));
        return;
      }

      const target = state.queue[state.queueIdx];
      const head = document.createElement('div');
      head.style.display = 'flex';
      head.style.justifyContent = 'space-between';
      head.style.alignItems = 'center';

      const h3 = document.createElement('h3');
      h3.textContent = 'Which structure is highlighted?';
      h3.style.fontSize = '1rem';

      const counter = document.createElement('span');
      counter.className = 'badge badge-accent tabular';
      counter.textContent = `${state.queueIdx + 1} / ${state.queue.length}`;
      head.append(h3, counter);
      sidePanel.appendChild(head);

      const optList = document.createElement('div');
      optList.className = 'mcq-options';

      state.currentChoices.forEach((choice, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'mcq-option';
        btn.disabled = state.currentAnswered;

        const keyEl = document.createElement('span');
        keyEl.className = 'mcq-key';
        keyEl.textContent = String(idx + 1);

        const textEl = document.createElement('span');
        textEl.textContent = choice.text;
        btn.append(keyEl, textEl);

        if (state.currentAnswered) {
          if (choice.isCorrect) btn.classList.add('is-correct');
          else if (state.lastFeedback?.picked === choice.text) btn.classList.add('is-wrong');
        }

        btn.addEventListener('click', () => handleMcqChoice(choice));
        optList.appendChild(btn);
      });

      sidePanel.appendChild(optList);

      if (state.lastFeedback) {
        sidePanel.appendChild(renderFeedbackBanner(state.lastFeedback));
      }

      if (state.currentAnswered) {
        const nextBtn = document.createElement('button');
        nextBtn.type = 'button';
        nextBtn.className = 'btn btn-primary';
        nextBtn.textContent = state.queueIdx + 1 < state.queue.length ? 'Next Label →' : 'Finish Figure';
        nextBtn.addEventListener('click', advanceSequential);
        sidePanel.appendChild(nextBtn);
      }
      return;
    }

    // 4. RECALL (FILL-IN-THE-BLANK) MODE
    if (state.mode === 'recall') {
      const done = state.queueIdx >= state.queue.length;
      if (done) {
        sidePanel.appendChild(renderModeCompleteCard('recall'));
        return;
      }

      const target = state.queue[state.queueIdx];
      const head = document.createElement('div');
      head.style.display = 'flex';
      head.style.justifyContent = 'space-between';
      head.style.alignItems = 'center';

      const h3 = document.createElement('h3');
      h3.textContent = 'Name the highlighted structure';
      h3.style.fontSize = '1rem';

      const counter = document.createElement('span');
      counter.className = 'badge badge-accent tabular';
      counter.textContent = `${state.queueIdx + 1} / ${state.queue.length}`;
      head.append(h3, counter);
      sidePanel.appendChild(head);

      const form = document.createElement('form');
      form.className = 'recall-form';

      const row = document.createElement('div');
      row.className = 'recall-input-row';

      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'input';
      input.placeholder = 'Type structure name...';
      input.autocomplete = 'off';
      input.spellcheck = false;
      input.disabled = state.currentAnswered;

      const submitBtn = document.createElement('button');
      submitBtn.type = 'submit';
      submitBtn.className = 'btn btn-primary';
      submitBtn.textContent = 'Check';
      submitBtn.disabled = state.currentAnswered;

      row.append(input, submitBtn);
      form.appendChild(row);

      const helperRow = document.createElement('div');
      helperRow.style.display = 'flex';
      helperRow.style.gap = '8px';
      helperRow.style.flexWrap = 'wrap';

      if (!state.currentAnswered) {
        const hintBtn = document.createElement('button');
        hintBtn.type = 'button';
        hintBtn.className = 'btn btn-ghost btn-sm';
        hintBtn.textContent = state.hintShown ? 'Hint Shown' : 'First-Letter Hint';
        hintBtn.disabled = state.hintShown;
        hintBtn.addEventListener('click', () => {
          state.hintShown = true;
          const firstLetters = target.text
            .split(/\s+/)
            .map((w) => `${w[0]}${'•'.repeat(Math.max(1, Math.min(5, w.length - 1)))}`)
            .join(' ');
          state.lastFeedback = {
            type: 'close',
            text: `Hint: ${target.hint || firstLetters}`,
          };
          renderSidePanel();
        });

        const revealBtn = document.createElement('button');
        revealBtn.type = 'button';
        revealBtn.className = 'btn btn-ghost btn-sm';
        revealBtn.textContent = 'Show Answer';
        revealBtn.addEventListener('click', () => {
          recordOutcome(target, false);
          state.solvedIds.add(target.id);
          state.currentAnswered = true;
          state.lastFeedback = {
            type: 'wrong',
            text: `Answer: ${target.text}`,
            note: target.note || '',
          };
          renderAll();
        });

        helperRow.append(hintBtn, revealBtn);
        form.appendChild(helperRow);
      }

      form.addEventListener('submit', (e) => {
        e.preventDefault();
        if (state.currentAnswered) {
          advanceSequential();
          return;
        }
        const evalRes = evaluateTypedAnswer(input.value, target.text, target.aliases);
        if (evalRes.status === 'empty') return;

        if (evalRes.correct) {
          recordOutcome(target, true);
          state.solvedIds.add(target.id);
          if (evalRes.status === 'close') state.closeIds.add(target.id);
          state.currentAnswered = true;
          state.lastFeedback = {
            type: evalRes.status === 'close' ? 'close' : 'correct',
            text: evalRes.message,
            note: target.note || '',
          };
          renderAll();
        } else {
          recordOutcome(target, false);
          state.lastFeedback = {
            type: 'wrong',
            text: evalRes.message,
            note: target.hint ? `Hint: ${target.hint}` : '',
          };
          renderSidePanel();
          flashWrongMask(target.id);
        }
      });

      sidePanel.appendChild(form);

      if (state.lastFeedback) {
        sidePanel.appendChild(renderFeedbackBanner(state.lastFeedback));
      }

      if (state.currentAnswered) {
        const nextBtn = document.createElement('button');
        nextBtn.type = 'button';
        nextBtn.className = 'btn btn-primary';
        nextBtn.textContent = state.queueIdx + 1 < state.queue.length ? 'Next Label →' : 'Finish Figure';
        nextBtn.addEventListener('click', advanceSequential);
        sidePanel.appendChild(nextBtn);
        setTimeout(() => nextBtn.focus(), 20);
      } else {
        setTimeout(() => input.focus(), 20);
      }
    }
  }

  function handleMcqChoice(choice) {
    if (state.currentAnswered) return;
    const target = state.queue[state.queueIdx];
    state.currentAnswered = true;
    recordOutcome(target, choice.isCorrect);
    state.solvedIds.add(target.id);

    state.lastFeedback = {
      type: choice.isCorrect ? 'correct' : 'wrong',
      picked: choice.text,
      text: choice.isCorrect ? `Correct: ${target.text}` : `Correct answer: ${target.text}`,
      note: target.note || '',
    };
    renderAll();
  }

  function advanceSequential() {
    state.queueIdx += 1;
    state.currentAnswered = false;
    state.lastFeedback = null;
    state.hintShown = false;

    if (state.queueIdx >= state.queue.length) {
      viewport.reset(true);
      renderAll();
      fireFigureRoundComplete();
      return;
    }

    if (state.mode === 'mcq') {
      prepareMcqStep();
    } else {
      focusCurrentQueueBox();
    }
    renderAll();
  }

  function renderFeedbackBanner(fb) {
    const box = document.createElement('div');
    box.className = `feedback-box is-${fb.type || 'correct'}`;
    box.setAttribute('aria-live', 'polite');

    const main = document.createElement('strong');
    main.textContent = fb.text;
    box.appendChild(main);

    if (fb.note) {
      const note = document.createElement('span');
      note.style.fontSize = '0.84rem';
      note.textContent = fb.note;
      box.appendChild(note);
    }
    return box;
  }

  function renderModeCompleteCard(mode) {
    const card = document.createElement('div');
    card.className = 'feedback-box is-correct';
    card.style.gap = '10px';

    const missedCount = state.missedIds.size;
    const firstTryCorrect = Math.max(0, activeLabels.length - missedCount);

    const title = document.createElement('strong');
    title.textContent = missedCount === 0
      ? `All ${activeLabels.length} labels mastered!`
      : `Figure complete — ${firstTryCorrect}/${activeLabels.length} on first try`;

    const btnRow = document.createElement('div');
    btnRow.style.display = 'flex';
    btnRow.style.flexWrap = 'wrap';
    btnRow.style.gap = '8px';

    if (mode !== 'recall') {
      const levelUpBtn = document.createElement('button');
      levelUpBtn.type = 'button';
      levelUpBtn.className = 'btn btn-primary btn-sm';
      levelUpBtn.textContent = 'Level up: Recall (Type) →';
      levelUpBtn.addEventListener('click', () => switchMode('recall'));
      btnRow.appendChild(levelUpBtn);
    }

    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'btn btn-sm';
    retryBtn.textContent = 'Practice Again';
    retryBtn.addEventListener('click', () => switchMode(mode));
    btnRow.appendChild(retryBtn);

    card.append(title, btnRow);
    return card;
  }

  function renderAll() {
    renderMasks();
    renderSidePanel();
  }

  // Keyboard shortcuts for desktop MCQ (1-4 & Enter)
  keyHandler = (e) => {
    if (e.target.closest('input, textarea, select')) return;
    if (state.mode === 'mcq' && state.queueIdx < state.queue.length) {
      if (!state.currentAnswered && e.key >= '1' && e.key <= '6') {
        const idx = Number(e.key) - 1;
        if (state.currentChoices[idx]) {
          handleMcqChoice(state.currentChoices[idx]);
        }
      } else if (state.currentAnswered && e.key === 'Enter') {
        advanceSequential();
      }
    }
  };
  window.addEventListener('keydown', keyHandler);

  switchMode(initialMode);

  return {
    destroy() {
      if (viewport) viewport.destroy();
      if (keyHandler) window.removeEventListener('keydown', keyHandler);
    },
  };
}
