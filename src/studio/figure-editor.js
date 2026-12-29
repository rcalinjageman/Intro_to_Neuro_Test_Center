/**
 * Interactive Figure Editor for Instructor Studio.
 * Features:
 * - Drag/drop, file picker, or Ctrl+V paste to upload figures (auto-flattened on white & compressed to WebP)
 * - 1-click Gemini Vision auto-detection of labels + bounding boxes + aliases
 * - Interactive canvas:
 *     * "Quiz Label" mode: draw, move, corner-resize, Shift+click multi-select & merge
 *     * "Cover / Hide" mode: draw non-quiz opaque masks (auto-matches surrounding background color!)
 *     * 1-click convert between Quiz Label <-> Cover Mask
 * - Unlabeled Pin/Hotspot mode option
 * - Easy 1-click CC Attribution preset tagging
 */

import { detectFigureLabels } from '../shared/gemini.js';
import { formatBytes, imageSrcToFlattenedBase64, optimizeFigureFile } from '../shared/image-utils.js';
import { CC_LICENSES, clamp01, getLicenseUrl, makeId, slugify } from '../shared/schema.js';

export function renderFigureEditor(container, {
  item,
  course,
  repo,
  getGeminiSettings,
  onChange,
  onToast,
  onOpenSettings,
}) {
  container.innerHTML = '';
  if (!Array.isArray(item.covers)) item.covers = [];

  const state = {
    drawTool: 'label', // 'label' | 'cover'
    selectedIds: new Set(item.labels[0] ? [item.labels[0].id] : []),
    selectedCoverId: null,
    resolvedImgUrl: '',
    detecting: false,
  };

  let dragMode = null;
  let pasteListener = null;
  let lastRenderedImg = null;

  async function refreshImageUrl() {
    state.resolvedImgUrl = item.image ? await repo.resolveImageUrl(item.image) : '';
    render();
  }

  async function handleImageFile(file) {
    if (!file || !file.type.startsWith('image/')) {
      onToast('Please choose an image file (PNG, JPG, WebP).', 'error');
      return;
    }
    try {
      const opt = await optimizeFigureFile(file, { maxDimension: 1800, quality: 0.86 });
      const baseSlug = slugify(file.name.replace(/\.[^.]+$/, ''), 'figure');
      const filename = `${baseSlug}-${Date.now().toString(36).slice(-4)}.${opt.ext}`;
      const relPath = `assets/images/${filename}`;

      const writeRes = await repo.writeBinary(relPath, opt.blob);
      item.image = relPath;
      item.naturalWidth = opt.width;
      item.naturalHeight = opt.height;
      if (!item.title || item.title === 'New Figure') {
        item.title = file.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ');
      }
      onChange();
      await refreshImageUrl();

      const msg = writeRes.savedToDisk
        ? `Saved ${relPath} (${formatBytes(opt.originalBytes)} → ${formatBytes(opt.optimizedBytes)})`
        : `Optimized image (${formatBytes(opt.optimizedBytes)}). Move downloaded file into assets/images/ or connect your local folder.`;
      onToast(msg, 'success');
    } catch (err) {
      onToast(`Image upload failed: ${err.message}`, 'error');
    }
  }

  async function runGeminiAutoDetect() {
    if (!item.image || !state.resolvedImgUrl) {
      onToast('Upload a figure image first.', 'error');
      return;
    }
    const { geminiApiKey, geminiModel } = getGeminiSettings();
    if (!geminiApiKey) {
      onToast('Add your Gemini API key in Settings to use auto-detection.', 'error');
      if (onOpenSettings) onOpenSettings();
      return;
    }
    if (item.labels.length > 0 && !confirm('Replace existing quiz labels with Gemini auto-detected labels? (Your Cover Masks will be kept.)')) {
      return;
    }

    state.detecting = true;
    render();

    try {
      const flat = await imageSrcToFlattenedBase64(state.resolvedImgUrl, { maxDimension: 1600 });
      const result = await detectFigureLabels({
        apiKey: geminiApiKey,
        model: geminiModel,
        base64: flat.base64,
        mimeType: flat.mimeType,
      });

      item.labels = result.labels;
      if ((!item.title || item.title === 'New Figure') && result.suggestedTitle) {
        item.title = result.suggestedTitle;
      }
      state.selectedCoverId = null;
      state.selectedIds = new Set(item.labels[0] ? [item.labels[0].id] : []);
      onChange();
      onToast(`Detected ${item.labels.length} labels! Tip: click any unwanted label and choose "Hide Only (Cover)" to mask it out.`, 'success');
    } catch (err) {
      onToast(err.message, 'error');
    } finally {
      state.detecting = false;
      render();
    }
  }

  function mergeSelectedBoxes() {
    const ids = Array.from(state.selectedIds);
    if (ids.length < 2) return;
    const chosen = item.labels.filter((l) => ids.includes(l.id));
    if (chosen.length < 2) return;

    chosen.sort((a, b) => (Math.abs(a.box.y - b.box.y) > 0.02 ? a.box.y - b.box.y : a.box.x - b.box.x));

    const minX = Math.min(...chosen.map((l) => l.box.x));
    const minY = Math.min(...chosen.map((l) => l.box.y));
    const maxX = Math.max(...chosen.map((l) => l.box.x + l.box.w));
    const maxY = Math.max(...chosen.map((l) => l.box.y + l.box.h));

    const merged = {
      id: chosen[0].id,
      text: chosen.map((l) => l.text).filter(Boolean).join(' '),
      aliases: Array.from(new Set(chosen.flatMap((l) => l.aliases || []))),
      hint: chosen.map((l) => l.hint).filter(Boolean)[0] || '',
      note: chosen.map((l) => l.note).filter(Boolean).join(' '),
      box: {
        x: round4(minX),
        y: round4(minY),
        w: round4(maxX - minX),
        h: round4(maxY - minY),
      },
      pin: chosen[0].pin || null,
    };

    const removeSet = new Set(chosen.slice(1).map((l) => l.id));
    item.labels = item.labels
      .filter((l) => !removeSet.has(l.id))
      .map((l) => (l.id === merged.id ? merged : l));

    state.selectedIds = new Set([merged.id]);
    onChange();
    render();
    onToast(`Merged ${chosen.length} boxes into "${merged.text}".`, 'success');
  }

  function convertSelectedLabelsToCovers() {
    const chosen = item.labels.filter((l) => state.selectedIds.has(l.id));
    if (!chosen.length) return;
    let lastCov = null;
    for (const lbl of chosen) {
      const fill = sampleBackgroundColor(lastRenderedImg, lbl.box);
      const cov = {
        id: makeId('cov'),
        fill,
        box: { ...lbl.box },
      };
      item.covers.push(cov);
      lastCov = cov;
    }
    item.labels = item.labels.filter((l) => !state.selectedIds.has(l.id));
    state.selectedIds.clear();
    state.selectedCoverId = lastCov ? lastCov.id : null;
    onChange();
    render();
    onToast(`Converted ${chosen.length} label${chosen.length === 1 ? '' : 's'} to Cover Mask (hidden, not quizzed).`, 'success');
  }

  function convertSelectedCoverToLabel() {
    const cov = item.covers.find((c) => c.id === state.selectedCoverId);
    if (!cov) return;
    const newLbl = {
      id: makeId('lbl'),
      text: `Label ${item.labels.length + 1}`,
      aliases: [],
      hint: '',
      note: '',
      box: { ...cov.box },
      pin: null,
    };
    item.covers = item.covers.filter((c) => c.id !== cov.id);
    item.labels.push(newLbl);
    state.selectedCoverId = null;
    state.selectedIds = new Set([newLbl.id]);
    onChange();
    render();
  }

  function deleteSelectedLabels() {
    if (!state.selectedIds.size) return;
    item.labels = item.labels.filter((l) => !state.selectedIds.has(l.id));
    state.selectedIds.clear();
    if (item.labels[0]) state.selectedIds.add(item.labels[0].id);
    onChange();
    render();
  }

  function deleteSelectedCover() {
    if (!state.selectedCoverId) return;
    item.covers = item.covers.filter((c) => c.id !== state.selectedCoverId);
    state.selectedCoverId = null;
    onChange();
    render();
  }

  function selectLabel(id, additive = false) {
    state.selectedCoverId = null;
    if (additive) {
      if (state.selectedIds.has(id)) state.selectedIds.delete(id);
      else state.selectedIds.add(id);
    } else {
      state.selectedIds = new Set([id]);
    }
  }

  function selectCover(id) {
    state.selectedIds.clear();
    state.selectedCoverId = id;
  }

  function render() {
    container.innerHTML = '';

    // 1. Metadata header fields
    const metaGrid = document.createElement('div');
    metaGrid.className = 'editor-grid-2';
    metaGrid.style.marginBottom = '14px';

    metaGrid.append(
      makeInputField('Figure Title', item.title, (val) => {
        item.title = val;
        onChange();
      }, 'e.g., Ventricular System of the Brain'),
      makeInputField('Student Prompt', item.prompt, (val) => {
        item.prompt = val;
        onChange();
      }, 'Identify the labeled structures on this figure.')
    );
    container.appendChild(metaGrid);

    // 2. If no image yet, show upload dropzone
    if (!item.image) {
      const dz = createUploadDropzone(handleImageFile);
      container.appendChild(dz);
      container.appendChild(renderAttributionPanel());
      return;
    }

    // 3. Interactive Canvas + Right Inspector
    const workspace = document.createElement('div');
    workspace.className = 'figure-editor-workspace';

    // Left: Canvas Wrap
    const canvasWrap = document.createElement('div');
    canvasWrap.className = 'editor-canvas-wrap';

    const toolbar = document.createElement('div');
    toolbar.className = 'editor-canvas-toolbar';

    const leftTools = document.createElement('div');
    leftTools.style.display = 'flex';
    leftTools.style.flexWrap = 'wrap';
    leftTools.style.gap = '8px';
    leftTools.style.alignItems = 'center';

    // Draw Tool Switcher: Quiz Label vs Cover / Hide Mask
    const toolToggle = document.createElement('div');
    toolToggle.className = 'tool-toggle';
    toolToggle.title = 'Choose what dragging on the figure draws';

    const drawLblBtn = document.createElement('button');
    drawLblBtn.type = 'button';
    drawLblBtn.className = state.drawTool === 'label' ? 'is-active' : '';
    drawLblBtn.textContent = 'Draw: Quiz Label';
    drawLblBtn.addEventListener('click', () => {
      state.drawTool = 'label';
      render();
    });

    const drawCovBtn = document.createElement('button');
    drawCovBtn.type = 'button';
    drawCovBtn.className = state.drawTool === 'cover' ? 'is-active-cover' : '';
    drawCovBtn.textContent = 'Draw: Cover / Hide';
    drawCovBtn.addEventListener('click', () => {
      state.drawTool = 'cover';
      render();
    });

    toolToggle.append(drawLblBtn, drawCovBtn);

    const detectBtn = document.createElement('button');
    detectBtn.type = 'button';
    detectBtn.className = 'btn btn-primary btn-sm';
    detectBtn.disabled = state.detecting;
    detectBtn.textContent = state.detecting ? 'Detecting Labels…' : '✨ Auto-Detect Labels';
    detectBtn.addEventListener('click', runGeminiAutoDetect);

    const replaceInput = document.createElement('input');
    replaceInput.type = 'file';
    replaceInput.accept = 'image/*';
    replaceInput.style.display = 'none';
    replaceInput.addEventListener('change', (e) => {
      if (e.target.files?.[0]) handleImageFile(e.target.files[0]);
    });

    const replaceBtn = document.createElement('button');
    replaceBtn.type = 'button';
    replaceBtn.className = 'btn btn-sm';
    replaceBtn.textContent = 'Replace Image';
    replaceBtn.addEventListener('click', () => replaceInput.click());

    leftTools.append(toolToggle, detectBtn, replaceBtn, replaceInput);

    if (state.selectedIds.size >= 2) {
      const mergeBtn = document.createElement('button');
      mergeBtn.type = 'button';
      mergeBtn.className = 'btn btn-soft btn-sm';
      mergeBtn.textContent = `Merge ${state.selectedIds.size} Selected`;
      mergeBtn.addEventListener('click', mergeSelectedBoxes);
      leftTools.appendChild(mergeBtn);
    }

    const rightTools = document.createElement('div');
    rightTools.style.display = 'flex';
    rightTools.style.gap = '8px';
    rightTools.style.alignItems = 'center';

    const styleSel = document.createElement('select');
    styleSel.className = 'select';
    styleSel.style.minHeight = '34px';
    styleSel.style.padding = '4px 8px';
    styleSel.style.fontSize = '0.82rem';
    styleSel.style.width = 'auto';
    styleSel.innerHTML = `
      <option value="occlusion:solid">Mask: Solid Boxes</option>
      <option value="occlusion:numbered">Mask: Numbered Boxes</option>
      <option value="pin:numbered">Mode: Unlabeled Pins</option>
    `;
    styleSel.value = `${item.interactionStyle || 'occlusion'}:${item.maskStyle || 'solid'}`;
    styleSel.addEventListener('change', () => {
      const [inter, mask] = styleSel.value.split(':');
      item.interactionStyle = inter;
      item.maskStyle = mask;
      if (inter === 'pin') {
        item.labels.forEach((l) => {
          if (!l.pin) {
            l.pin = {
              x: round4(l.box.x + l.box.w / 2),
              y: round4(l.box.y + l.box.h / 2),
            };
          }
        });
      }
      onChange();
      render();
    });
    rightTools.appendChild(styleSel);

    toolbar.append(leftTools, rightTools);

    const stageViewport = document.createElement('div');
    stageViewport.className = 'editor-stage-viewport';

    const stage = document.createElement('div');
    stage.className = 'editor-stage';

    const img = document.createElement('img');
    img.crossOrigin = 'anonymous';
    img.src = state.resolvedImgUrl || item.image;
    img.alt = item.title || 'Figure preview';
    img.draggable = false;
    lastRenderedImg = img;
    stage.appendChild(img);

    // A. Render Cover / Hide Masks
    item.covers.forEach((cov, idx) => {
      const isSelected = state.selectedCoverId === cov.id;
      const covEl = document.createElement('div');
      covEl.className = `editor-cover${isSelected ? ' is-selected' : ''}`;
      covEl.dataset.coverId = cov.id;
      covEl.style.left = `${cov.box.x * 100}%`;
      covEl.style.top = `${cov.box.y * 100}%`;
      covEl.style.width = `${cov.box.w * 100}%`;
      covEl.style.height = `${cov.box.h * 100}%`;
      covEl.style.backgroundColor = cov.fill || '#ffffff';

      const badge = document.createElement('div');
      badge.className = 'editor-cover-badge';
      badge.textContent = `Hidden ${idx + 1}`;
      covEl.appendChild(badge);

      covEl.addEventListener('pointerdown', (e) => {
        if (e.target.classList.contains('resize-handle')) return;
        e.stopPropagation();
        selectCover(cov.id);
        dragMode = {
          type: 'move-box',
          targetObj: cov,
          domEl: covEl,
          startClientX: e.clientX,
          startClientY: e.clientY,
          origBox: { ...cov.box },
          stageRect: stage.getBoundingClientRect(),
        };
        attachDragListeners();
      });

      if (isSelected) {
        for (const corner of ['nw', 'ne', 'sw', 'se']) {
          const handle = document.createElement('div');
          handle.className = `resize-handle ${corner}`;
          handle.style.borderColor = '#6d28d9';
          handle.addEventListener('pointerdown', (e) => {
            e.stopPropagation();
            dragMode = {
              type: 'resize-box',
              corner,
              targetObj: cov,
              domEl: covEl,
              startClientX: e.clientX,
              startClientY: e.clientY,
              origBox: { ...cov.box },
              stageRect: stage.getBoundingClientRect(),
            };
            attachDragListeners();
          });
          covEl.appendChild(handle);
        }
      }

      stage.appendChild(covEl);
    });

    // B. Render Quiz Label Boxes or Pins
    const isPinMode = item.interactionStyle === 'pin';
    item.labels.forEach((lbl, idx) => {
      const isSelected = state.selectedIds.has(lbl.id);

      if (isPinMode) {
        const pinPos = lbl.pin || { x: lbl.box.x + lbl.box.w / 2, y: lbl.box.y + lbl.box.h / 2 };
        const pinEl = document.createElement('div');
        pinEl.className = `label-pin${isSelected ? ' is-active' : ''}`;
        pinEl.style.left = `${pinPos.x * 100}%`;
        pinEl.style.top = `${pinPos.y * 100}%`;
        pinEl.textContent = String(idx + 1);
        pinEl.title = lbl.text || `Pin ${idx + 1}`;
        pinEl.addEventListener('pointerdown', (e) => {
          e.stopPropagation();
          selectLabel(lbl.id, e.shiftKey);
          dragMode = {
            type: 'move-pin',
            label: lbl,
            stageRect: stage.getBoundingClientRect(),
          };
          attachDragListeners();
        });
        stage.appendChild(pinEl);
        return;
      }

      const boxEl = document.createElement('div');
      boxEl.className = `editor-box${isSelected ? ' is-selected' : ''}`;
      boxEl.dataset.labelId = lbl.id;
      boxEl.style.left = `${lbl.box.x * 100}%`;
      boxEl.style.top = `${lbl.box.y * 100}%`;
      boxEl.style.width = `${lbl.box.w * 100}%`;
      boxEl.style.height = `${lbl.box.h * 100}%`;

      const badge = document.createElement('div');
      badge.className = 'editor-box-badge';
      badge.textContent = `${idx + 1}. ${lbl.text || '(unnamed)'}`;
      boxEl.appendChild(badge);

      boxEl.addEventListener('pointerdown', (e) => {
        if (e.target.classList.contains('resize-handle')) return;
        e.stopPropagation();
        selectLabel(lbl.id, e.shiftKey);
        dragMode = {
          type: 'move-box',
          targetObj: lbl,
          domEl: boxEl,
          startClientX: e.clientX,
          startClientY: e.clientY,
          origBox: { ...lbl.box },
          stageRect: stage.getBoundingClientRect(),
        };
        attachDragListeners();
      });

      if (isSelected && state.selectedIds.size === 1) {
        for (const corner of ['nw', 'ne', 'sw', 'se']) {
          const handle = document.createElement('div');
          handle.className = `resize-handle ${corner}`;
          handle.addEventListener('pointerdown', (e) => {
            e.stopPropagation();
            dragMode = {
              type: 'resize-box',
              corner,
              targetObj: lbl,
              domEl: boxEl,
              startClientX: e.clientX,
              startClientY: e.clientY,
              origBox: { ...lbl.box },
              stageRect: stage.getBoundingClientRect(),
            };
            attachDragListeners();
          });
          boxEl.appendChild(handle);
        }
      }

      stage.appendChild(boxEl);
    });

    // Draw new Quiz Label OR Cover Mask on empty canvas drag
    stage.addEventListener('pointerdown', (e) => {
      if (e.target !== stage && e.target !== img) return;
      const rect = stage.getBoundingClientRect();
      const nx = clamp01((e.clientX - rect.left) / rect.width);
      const ny = clamp01((e.clientY - rect.top) / rect.height);

      if (state.drawTool === 'label' && isPinMode) {
        const newLbl = {
          id: makeId('lbl'),
          text: `Label ${item.labels.length + 1}`,
          aliases: [],
          hint: '',
          note: '',
          box: { x: round4(clamp01(nx - 0.04)), y: round4(clamp01(ny - 0.025)), w: 0.08, h: 0.05 },
          pin: { x: round4(nx), y: round4(ny) },
        };
        item.labels.push(newLbl);
        state.selectedCoverId = null;
        state.selectedIds = new Set([newLbl.id]);
        onChange();
        render();
        return;
      }

      const draftBox = document.createElement('div');
      draftBox.className = state.drawTool === 'cover' ? 'editor-cover is-selected' : 'editor-box is-selected';
      if (state.drawTool === 'cover') {
        draftBox.style.backgroundColor = 'rgba(255, 255, 255, 0.78)';
      }
      draftBox.style.left = `${nx * 100}%`;
      draftBox.style.top = `${ny * 100}%`;
      draftBox.style.width = '0%';
      draftBox.style.height = '0%';
      stage.appendChild(draftBox);

      dragMode = {
        type: 'draw',
        kind: state.drawTool,
        startX: nx,
        startY: ny,
        currX: nx,
        currY: ny,
        stageRect: rect,
        draftEl: draftBox,
      };
      attachDragListeners();
    });

    const tipBar = document.createElement('div');
    tipBar.className = 'attribution-bar';
    tipBar.textContent = state.drawTool === 'cover'
      ? 'Cover / Hide mode: Drag over any extra text or callouts to hide them seamlessly (auto-matches surrounding background color; students will not be quizzed on hidden areas).'
      : isPinMode
        ? 'Click anywhere on the figure to drop a numbered pin. Drag pins to reposition.'
        : 'Quiz Label mode: Drag on empty space to draw a quiz box. Shift+click boxes to merge. Switch to "Cover / Hide" above to mask out extra text without quizzing on it.';

    stageViewport.appendChild(stage);
    canvasWrap.append(toolbar, stageViewport, tipBar);

    // Right: Inspector Panel
    const inspector = document.createElement('div');
    inspector.className = 'editor-inspector';

    const selectedCover = state.selectedCoverId
      ? item.covers.find((c) => c.id === state.selectedCoverId)
      : null;
    const selLabels = item.labels.filter((l) => state.selectedIds.has(l.id));

    if (selectedCover) {
      renderCoverInspector(inspector, selectedCover, stage);
    } else if (selLabels.length === 1) {
      const lbl = selLabels[0];
      const head = document.createElement('div');
      head.style.display = 'flex';
      head.style.justifyContent = 'space-between';
      head.style.alignItems = 'center';
      head.style.gap = '6px';

      const h4 = document.createElement('h4');
      h4.textContent = 'Selected Quiz Label';

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-danger btn-sm';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', deleteSelectedLabels);
      head.append(h4, delBtn);

      const convertBtn = document.createElement('button');
      convertBtn.type = 'button';
      convertBtn.className = 'btn btn-sm';
      convertBtn.textContent = 'Hide Only (Convert to Cover Mask)';
      convertBtn.title = 'Keep this text masked out for students, but do not quiz them on it';
      convertBtn.addEventListener('click', convertSelectedLabelsToCovers);

      inspector.append(
        head,
        makeInputField('Label Text (Correct Answer)', lbl.text, (v) => {
          lbl.text = v;
          onChange();
          const el = stage.querySelector(`[data-label-id="${CSS.escape(lbl.id)}"] .editor-box-badge`);
          if (el) el.textContent = `${item.labels.indexOf(lbl) + 1}. ${lbl.text || '(unnamed)'}`;
        }),
        makeInputField(
          'Accepted Aliases / Abbreviations (comma-separated)',
          (lbl.aliases || []).join(', '),
          (v) => {
            lbl.aliases = v.split(',').map((s) => s.trim()).filter(Boolean);
            onChange();
          },
          'e.g., 3rd ventricle, V3'
        ),
        makeInputField('Hint (optional)', lbl.hint || '', (v) => {
          lbl.hint = v;
          onChange();
        }, 'Shown if student asks for a hint'),
        makeInputField('Study Note (optional)', lbl.note || '', (v) => {
          lbl.note = v;
          onChange();
        }, 'Brief fact shown after student answers'),
        convertBtn
      );
    } else if (selLabels.length > 1) {
      const p = document.createElement('p');
      p.style.fontSize = '0.88rem';
      p.textContent = `${selLabels.length} boxes selected. Merge them if one label was split across lines, or convert them to Cover Masks.`;
      const mBtn = document.createElement('button');
      mBtn.type = 'button';
      mBtn.className = 'btn btn-primary btn-sm';
      mBtn.textContent = `Merge ${selLabels.length} Boxes`;
      mBtn.addEventListener('click', mergeSelectedBoxes);
      const covBtn = document.createElement('button');
      covBtn.type = 'button';
      covBtn.className = 'btn btn-sm';
      covBtn.textContent = `Convert ${selLabels.length} to Cover Masks`;
      covBtn.addEventListener('click', convertSelectedLabelsToCovers);
      const dBtn = document.createElement('button');
      dBtn.type = 'button';
      dBtn.className = 'btn btn-danger btn-sm';
      dBtn.textContent = `Delete ${selLabels.length} Selected`;
      dBtn.addEventListener('click', deleteSelectedLabels);
      inspector.append(p, mBtn, covBtn, dBtn);
    } else {
      const p = document.createElement('p');
      p.style.fontSize = '0.86rem';
      p.style.color = 'var(--ink-muted)';
      p.textContent = 'Click a label or cover mask on the figure to edit it, drag to draw a new one, or click Auto-Detect Labels.';
      inspector.appendChild(p);
    }

    // List of Quiz Labels
    const listTitle = document.createElement('div');
    listTitle.className = 'sidebar-section-title';
    listTitle.style.marginTop = '6px';
    listTitle.textContent = `Quiz Labels (${item.labels.length})`;
    inspector.appendChild(listTitle);

    const listEl = document.createElement('div');
    listEl.className = 'label-list-scroll';
    item.labels.forEach((lbl, idx) => {
      const row = document.createElement('div');
      row.className = `label-list-row${state.selectedIds.has(lbl.id) ? ' is-selected' : ''}`;
      const span = document.createElement('span');
      span.textContent = `${idx + 1}. ${lbl.text || '(unnamed)'}`;
      const aliasCount = (lbl.aliases || []).length;
      row.appendChild(span);
      if (aliasCount > 0) {
        const b = document.createElement('span');
        b.className = 'badge';
        b.textContent = `+${aliasCount}`;
        row.appendChild(b);
      }
      row.addEventListener('click', (e) => {
        selectLabel(lbl.id, e.shiftKey);
        render();
      });
      listEl.appendChild(row);
    });
    inspector.appendChild(listEl);

    // List of Cover Masks (when any exist)
    if (item.covers.length > 0) {
      const covTitle = document.createElement('div');
      covTitle.className = 'sidebar-section-title';
      covTitle.style.marginTop = '6px';
      covTitle.textContent = `Cover / Hide Masks (${item.covers.length})`;
      inspector.appendChild(covTitle);

      const covList = document.createElement('div');
      covList.className = 'label-list-scroll';
      covList.style.maxHeight = '140px';
      item.covers.forEach((cov, idx) => {
        const row = document.createElement('div');
        row.className = `label-list-row${state.selectedCoverId === cov.id ? ' is-selected' : ''}`;
        const left = document.createElement('span');
        left.style.display = 'inline-flex';
        left.style.alignItems = 'center';
        left.style.gap = '7px';

        const dot = document.createElement('span');
        dot.style.width = '14px';
        dot.style.height = '14px';
        dot.style.borderRadius = '4px';
        dot.style.border = '1px solid var(--border-strong)';
        dot.style.backgroundColor = cov.fill || '#ffffff';

        const txt = document.createElement('span');
        txt.textContent = `Hidden Area ${idx + 1}`;
        left.append(dot, txt);
        row.appendChild(left);

        row.addEventListener('click', () => {
          selectCover(cov.id);
          render();
        });
        covList.appendChild(row);
      });
      inspector.appendChild(covList);
    }

    workspace.append(canvasWrap, inspector);
    container.appendChild(workspace);

    // 4. CC Attribution Tagging Card
    container.appendChild(renderAttributionPanel());
  }

  function renderCoverInspector(inspector, cov, stage) {
    const head = document.createElement('div');
    head.style.display = 'flex';
    head.style.justifyContent = 'space-between';
    head.style.alignItems = 'center';

    const h4 = document.createElement('h4');
    h4.textContent = 'Cover / Hide Mask';

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-danger btn-sm';
    delBtn.textContent = 'Delete';
    delBtn.addEventListener('click', deleteSelectedCover);
    head.append(h4, delBtn);

    const desc = document.createElement('p');
    desc.style.fontSize = '0.84rem';
    desc.style.color = 'var(--ink-muted)';
    desc.textContent = 'Hides extra textbook text or callouts cleanly in Student View without quizzing on it.';

    const colorField = document.createElement('div');
    colorField.className = 'field';
    const cLbl = document.createElement('label');
    cLbl.textContent = 'Mask Fill Color';

    const swatchRow = document.createElement('div');
    swatchRow.className = 'color-swatch-row';

    const setFill = (hex) => {
      cov.fill = hex;
      onChange();
      const el = stage.querySelector(`[data-cover-id="${CSS.escape(cov.id)}"]`);
      if (el) el.style.backgroundColor = hex;
      render();
    };

    const autoBtn = document.createElement('button');
    autoBtn.type = 'button';
    autoBtn.className = 'btn btn-soft btn-sm';
    autoBtn.textContent = 'Auto-Match BG';
    autoBtn.title = 'Sample the surrounding image pixels to blend seamlessly';
    autoBtn.addEventListener('click', () => {
      const sampled = sampleBackgroundColor(lastRenderedImg, cov.box);
      setFill(sampled);
    });
    swatchRow.appendChild(autoBtn);

    for (const [hex, title] of [['#ffffff', 'Pure White'], ['#f3f7fb', 'Soft Pale Blue'], ['#f1f5f9', 'Light Gray']]) {
      const sw = document.createElement('button');
      sw.type = 'button';
      sw.className = `color-swatch${(cov.fill || '').toLowerCase() === hex ? ' is-active' : ''}`;
      sw.style.backgroundColor = hex;
      sw.title = title;
      sw.addEventListener('click', () => setFill(hex));
      swatchRow.appendChild(sw);
    }

    const picker = document.createElement('input');
    picker.type = 'color';
    picker.value = toHexColor(cov.fill || '#ffffff');
    picker.title = 'Pick custom fill color';
    picker.style.width = '34px';
    picker.style.height = '28px';
    picker.style.padding = '0';
    picker.style.border = '1px solid var(--border-strong)';
    picker.style.borderRadius = '6px';
    picker.style.cursor = 'pointer';
    picker.addEventListener('input', () => {
      cov.fill = picker.value;
      onChange();
      const el = stage.querySelector(`[data-cover-id="${CSS.escape(cov.id)}"]`);
      if (el) el.style.backgroundColor = picker.value;
    });
    swatchRow.appendChild(picker);

    colorField.append(cLbl, swatchRow);

    const toLabelBtn = document.createElement('button');
    toLabelBtn.type = 'button';
    toLabelBtn.className = 'btn btn-sm';
    toLabelBtn.textContent = 'Convert to Quiz Label';
    toLabelBtn.addEventListener('click', convertSelectedCoverToLabel);

    inspector.append(head, desc, colorField, toLabelBtn);
  }

  function renderAttributionPanel() {
    const card = document.createElement('div');
    card.className = 'card card-padded';
    card.style.marginTop = '16px';
    card.style.display = 'flex';
    card.style.flexDirection = 'column';
    card.style.gap = '12px';

    const h4 = document.createElement('h4');
    h4.textContent = 'CC License & Figure Attribution';
    card.appendChild(h4);

    const attr = item.attribution;
    const grid1 = document.createElement('div');
    grid1.className = 'editor-grid-2';

    const presetField = document.createElement('div');
    presetField.className = 'field';
    const presetLbl = document.createElement('label');
    presetLbl.textContent = 'Source Preset (Course-wide)';
    const presetSel = document.createElement('select');
    presetSel.className = 'select';
    const noneOpt = document.createElement('option');
    noneOpt.value = '';
    noneOpt.textContent = '— Custom / No Preset —';
    presetSel.appendChild(noneOpt);
    for (const p of course.attributionPresets || []) {
      const o = document.createElement('option');
      o.value = p.id;
      o.textContent = `${p.name} (${p.license})`;
      presetSel.appendChild(o);
    }
    presetSel.value = attr.presetId || '';
    presetSel.addEventListener('change', () => {
      attr.presetId = presetSel.value;
      const chosen = (course.attributionPresets || []).find((p) => p.id === attr.presetId);
      if (chosen) {
        attr.citation = chosen.citation;
        attr.license = chosen.license;
        attr.licenseUrl = chosen.licenseUrl || getLicenseUrl(chosen.license);
        if (!attr.sourceUrl && chosen.sourceUrl) attr.sourceUrl = chosen.sourceUrl;
      }
      onChange();
      render();
    });
    presetField.append(presetLbl, presetSel);

    const licField = document.createElement('div');
    licField.className = 'field';
    const licLbl = document.createElement('label');
    licLbl.textContent = 'License';
    const licSel = document.createElement('select');
    licSel.className = 'select';
    for (const l of CC_LICENSES) {
      const o = document.createElement('option');
      o.value = l.id;
      o.textContent = l.label;
      licSel.appendChild(o);
    }
    licSel.value = attr.license || 'CC BY 4.0';
    licSel.addEventListener('change', () => {
      attr.license = licSel.value;
      attr.licenseUrl = getLicenseUrl(licSel.value);
      onChange();
    });
    licField.append(licLbl, licSel);

    grid1.append(presetField, licField);

    const grid2 = document.createElement('div');
    grid2.className = 'editor-grid-2';
    grid2.append(
      makeInputField('Figure Number / Caption Title', attr.figureTitle || '', (v) => {
        attr.figureTitle = v;
        onChange();
      }, 'e.g., Figure 2.14: Ventricular System'),
      makeInputField('Source URL (optional)', attr.sourceUrl || '', (v) => {
        attr.sourceUrl = v;
        onChange();
      }, 'https://openstax.org/...')
    );

    const citField = makeInputField('Citation / Author Credit', attr.citation || '', (v) => {
      attr.citation = v;
      onChange();
    }, 'Kirby, E. D., et al. (2024). Introduction to Behavioral Neuroscience.');

    card.append(grid1, grid2, citField);
    return card;
  }

  function attachDragListeners() {
    const onMove = (e) => {
      if (!dragMode) return;
      const r = dragMode.stageRect;
      if (dragMode.type === 'draw') {
        dragMode.currX = clamp01((e.clientX - r.left) / r.width);
        dragMode.currY = clamp01((e.clientY - r.top) / r.height);
        const x = Math.min(dragMode.startX, dragMode.currX);
        const y = Math.min(dragMode.startY, dragMode.currY);
        const w = Math.abs(dragMode.currX - dragMode.startX);
        const h = Math.abs(dragMode.currY - dragMode.startY);
        dragMode.draftEl.style.left = `${x * 100}%`;
        dragMode.draftEl.style.top = `${y * 100}%`;
        dragMode.draftEl.style.width = `${w * 100}%`;
        dragMode.draftEl.style.height = `${h * 100}%`;
      } else if (dragMode.type === 'move-box') {
        const dx = (e.clientX - dragMode.startClientX) / r.width;
        const dy = (e.clientY - dragMode.startClientY) / r.height;
        const b = dragMode.origBox;
        dragMode.targetObj.box.x = round4(clamp01(Math.min(1 - b.w, Math.max(0, b.x + dx))));
        dragMode.targetObj.box.y = round4(clamp01(Math.min(1 - b.h, Math.max(0, b.y + dy))));
        syncBoxDom(dragMode.domEl, dragMode.targetObj.box);
      } else if (dragMode.type === 'move-pin') {
        dragMode.label.pin = {
          x: round4(clamp01((e.clientX - r.left) / r.width)),
          y: round4(clamp01((e.clientY - r.top) / r.height)),
        };
        render();
      } else if (dragMode.type === 'resize-box') {
        const dx = (e.clientX - dragMode.startClientX) / r.width;
        const dy = (e.clientY - dragMode.startClientY) / r.height;
        let { x, y, w, h } = dragMode.origBox;
        let x2 = x + w;
        let y2 = y + h;
        const c = dragMode.corner;
        if (c.includes('w')) x = clamp01(Math.min(x2 - 0.02, x + dx));
        if (c.includes('e')) x2 = clamp01(Math.max(x + 0.02, x2 + dx));
        if (c.includes('n')) y = clamp01(Math.min(y2 - 0.02, y + dy));
        if (c.includes('s')) y2 = clamp01(Math.max(y + 0.02, y2 + dy));
        dragMode.targetObj.box = {
          x: round4(x),
          y: round4(y),
          w: round4(x2 - x),
          h: round4(y2 - y),
        };
        syncBoxDom(dragMode.domEl, dragMode.targetObj.box);
      }
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (!dragMode) return;
      if (dragMode.type === 'draw') {
        const x = Math.min(dragMode.startX, dragMode.currX);
        const y = Math.min(dragMode.startY, dragMode.currY);
        const w = Math.abs(dragMode.currX - dragMode.startX);
        const h = Math.abs(dragMode.currY - dragMode.startY);
        dragMode.draftEl.remove();

        if (w > 0.015 && h > 0.012) {
          const box = { x: round4(x), y: round4(y), w: round4(w), h: round4(h) };
          if (dragMode.kind === 'cover') {
            const fill = sampleBackgroundColor(lastRenderedImg, box);
            const newCov = { id: makeId('cov'), fill, box };
            item.covers.push(newCov);
            selectCover(newCov.id);
          } else {
            const newLbl = {
              id: makeId('lbl'),
              text: `Label ${item.labels.length + 1}`,
              aliases: [],
              hint: '',
              note: '',
              box,
              pin: null,
            };
            item.labels.push(newLbl);
            selectLabel(newLbl.id, false);
          }
          onChange();
        }
      } else {
        onChange();
      }
      dragMode = null;
      render();
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  function syncBoxDom(el, box) {
    if (!el) return;
    el.style.left = `${box.x * 100}%`;
    el.style.top = `${box.y * 100}%`;
    el.style.width = `${box.w * 100}%`;
    el.style.height = `${box.h * 100}%`;
  }

  pasteListener = (e) => {
    if (e.target.closest('input, textarea')) return;
    const files = e.clipboardData?.files;
    if (files && files.length && files[0].type.startsWith('image/')) {
      e.preventDefault();
      handleImageFile(files[0]);
    }
  };
  window.addEventListener('paste', pasteListener);

  refreshImageUrl();

  return {
    destroy() {
      if (pasteListener) window.removeEventListener('paste', pasteListener);
    },
  };
}

/**
 * Samples pixels along the outer edge of a drawn Cover Mask box on the figure image
 * (composited over white) and picks the brightest quartile median color so text
 * inside diagrams on white or pale-tinted regions blends cleanly.
 */
function sampleBackgroundColor(imgEl, box) {
  try {
    if (!imgEl || !imgEl.naturalWidth || !imgEl.naturalHeight) return '#ffffff';
    const w = Math.min(800, imgEl.naturalWidth);
    const h = Math.round((w / imgEl.naturalWidth) * imgEl.naturalHeight);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(imgEl, 0, 0, w, h);

    const x1 = Math.max(0, Math.min(w - 1, Math.floor(box.x * w)));
    const y1 = Math.max(0, Math.min(h - 1, Math.floor(box.y * h)));
    const x2 = Math.max(x1, Math.min(w - 1, Math.ceil((box.x + box.w) * w)));
    const y2 = Math.max(y1, Math.min(h - 1, Math.ceil((box.y + box.h) * h)));

    const samples = [];
    const steps = 10;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const px = Math.round(x1 + (x2 - x1) * t);
      const py = Math.round(y1 + (y2 - y1) * t);
      for (const [sx, sy] of [[px, y1], [px, y2], [x1, py], [x2, py]]) {
        const d = ctx.getImageData(sx, sy, 1, 1).data;
        const lum = 0.299 * d[0] + 0.587 * d[1] + 0.114 * d[2];
        samples.push({ r: d[0], g: d[1], b: d[2], lum });
      }
    }

    // Prefer the lighter half of edge pixels so black lines/borders don't darken the fill
    samples.sort((a, b) => b.lum - a.lum);
    const topHalf = samples.slice(0, Math.max(1, Math.floor(samples.length / 2)));
    const avgR = Math.round(topHalf.reduce((s, p) => s + p.r, 0) / topHalf.length);
    const avgG = Math.round(topHalf.reduce((s, p) => s + p.g, 0) / topHalf.length);
    const avgB = Math.round(topHalf.reduce((s, p) => s + p.b, 0) / topHalf.length);

    return rgbToHex(avgR, avgG, avgB);
  } catch {
    return '#ffffff';
  }
}

function rgbToHex(r, g, b) {
  return `#${[r, g, b].map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('')}`;
}

function toHexColor(color) {
  return /^#[0-9a-f]{6}$/i.test(color) ? color : '#ffffff';
}

function createUploadDropzone(onFile) {
  const dz = document.createElement('div');
  dz.className = 'upload-dropzone';

  const icon = document.createElement('div');
  icon.style.fontSize = '2rem';
  icon.textContent = '🖼️';

  const title = document.createElement('strong');
  title.textContent = 'Drop a textbook figure here, click to browse, or press Ctrl+V to paste';

  const sub = document.createElement('span');
  sub.style.fontSize = '0.85rem';
  sub.style.color = 'var(--ink-muted)';
  sub.textContent = 'PNG, JPG, or WebP. Transparent backgrounds are automatically placed on white and compressed to crisp WebP.';

  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.style.display = 'none';
  input.addEventListener('change', (e) => {
    if (e.target.files?.[0]) onFile(e.target.files[0]);
  });

  dz.addEventListener('click', () => input.click());
  dz.addEventListener('dragover', (e) => {
    e.preventDefault();
    dz.classList.add('is-dragover');
  });
  dz.addEventListener('dragleave', () => dz.classList.remove('is-dragover'));
  dz.addEventListener('drop', (e) => {
    e.preventDefault();
    dz.classList.remove('is-dragover');
    if (e.dataTransfer?.files?.[0]) onFile(e.dataTransfer.files[0]);
  });

  dz.append(icon, title, sub, input);
  return dz;
}

function makeInputField(labelText, value, onInput, placeholder = '') {
  const wrap = document.createElement('div');
  wrap.className = 'field';
  const lbl = document.createElement('label');
  lbl.textContent = labelText;
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'input';
  input.value = value || '';
  input.placeholder = placeholder;
  input.addEventListener('input', () => onInput(input.value));
  wrap.append(lbl, input);
  return wrap;
}

function round4(n) {
  return Math.round(n * 10000) / 10000;
}
