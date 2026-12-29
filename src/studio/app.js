/**
 * Instructor Studio Main Controller (studio.html).
 * Handles:
 * - Connecting local repo folder (File System Access API) or read/download fallback
 * - Course info, CC Attribution Presets, Chapters, and Quizzes management
 * - Figure Editor & Standard Question Editor
 * - Gemini AI Bulk Question Import (copy/paste from Word/Docs -> structured JSON)
 * - Live Student Preview modal
 */

import { exportQuizToCanvasQti } from '../shared/export-canvas.js';
import { exportQuizToDocx } from '../shared/export-docx.js';
import { RepoAdapter, supportsDirectoryPicker, triggerDownload } from '../shared/fs-adapter.js';
import {
  detectFigureLabels,
  generateMisspellingsBatch,
  listAvailableGeminiModels,
  parseBulkQuestions,
  testGeminiKey,
} from '../shared/gemini.js';
import { formatBytes, imageSrcToFlattenedBase64, optimizeFigureFile } from '../shared/image-utils.js';
import {
  CC_LICENSES,
  createEmptyFigureItem,
  createEmptyMatchingItem,
  createEmptyMcqItem,
  createEmptyShortAnswerItem,
  getLicenseUrl,
  makeId,
  normalizeCourse,
  normalizeQuiz,
  slugify,
} from '../shared/schema.js';
import { loadStudioSettings, saveStudioSettings } from '../shared/storage.js';
import { mountQuizSession } from '../student/app.js';
import { renderFigureEditor } from './figure-editor.js';
import { renderQuestionEditor } from './question-editor.js';

const repo = new RepoAdapter();

const state = {
  course: null,
  quizzes: new Map(), // quizId -> quiz object
  view: 'quiz', // 'course' | 'quiz'
  activeChapterId: null,
  activeQuizId: null,
  activeItemIndex: 0,
  dirtyCourse: false,
  dirtyQuizIds: new Set(),
  activeEditorCleanup: null,
  previewCleanup: null,
};

const sidebarEl = document.getElementById('studio-sidebar');
const mainEl = document.getElementById('studio-main');
const folderPillEl = document.getElementById('folder-status-pill');
const connectBtn = document.getElementById('connect-folder-btn');
const saveBtn = document.getElementById('save-all-btn');
const settingsBtn = document.getElementById('open-settings-btn');
const settingsDialog = document.getElementById('settings-modal');
const bulkDialog = document.getElementById('bulk-import-modal');
const batchDialog = document.getElementById('batch-figures-modal');
const exportDialog = document.getElementById('export-quiz-modal');
const previewDialog = document.getElementById('preview-modal');
const toastStack = document.getElementById('toast-stack');

function showToast(message, kind = 'info') {
  const el = document.createElement('div');
  el.className = `toast${kind === 'success' ? ' is-success' : kind === 'error' ? ' is-error' : ''}`;
  el.textContent = message;
  toastStack.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

function updateSaveButton() {
  const dirtyCount = (state.dirtyCourse ? 1 : 0) + state.dirtyQuizIds.size;
  if (dirtyCount > 0) {
    saveBtn.textContent = repo.isConnected ? `Save Changes (${dirtyCount})` : `Download Updated JSON (${dirtyCount})`;
    saveBtn.className = 'btn btn-success btn-sm';
  } else {
    saveBtn.textContent = repo.isConnected ? 'All Saved' : 'Export JSON';
    saveBtn.className = 'btn btn-sm';
  }
}

function updateFolderStatus() {
  if (repo.isConnected) {
    folderPillEl.className = 'folder-status-pill is-connected';
    folderPillEl.textContent = `Folder Connected: ${repo.folderName}`;
    connectBtn.textContent = 'Switch Folder';
  } else {
    folderPillEl.className = 'folder-status-pill';
    folderPillEl.textContent = supportsDirectoryPicker()
      ? 'Not Connected (Preview Only)'
      : 'Download Mode (Use Chrome/Edge for Direct Save)';
    connectBtn.textContent = 'Open Local Repo Folder';
  }
  updateSaveButton();
}

async function loadWorkspaceData() {
  state.quizzes.clear();
  state.dirtyCourse = false;
  state.dirtyQuizIds.clear();

  const rawCourse = await repo.readJson('data/course.json').catch(() => null);
  state.course = normalizeCourse(
    rawCourse || {
      title: 'New Course',
      code: 'COURSE 101',
      chapters: [{ id: 'ch-1', number: 1, title: 'Chapter 1', quizzes: [] }],
    }
  );

  for (const ch of state.course.chapters) {
    for (const qm of ch.quizzes) {
      const rawQuiz = await repo.readJson(qm.file).catch(() => null);
      if (rawQuiz) {
        state.quizzes.set(qm.id, normalizeQuiz(rawQuiz));
      } else {
        state.quizzes.set(qm.id, normalizeQuiz({ id: qm.id, title: qm.title, chapterId: ch.id, items: [] }));
      }
    }
  }

  // Pick first available quiz or course settings
  const firstCh = state.course.chapters[0];
  const firstQ = firstCh?.quizzes?.[0];
  if (firstQ) {
    state.view = 'quiz';
    state.activeChapterId = firstCh.id;
    state.activeQuizId = firstQ.id;
    state.activeItemIndex = 0;
  } else {
    state.view = 'course';
  }

  updateFolderStatus();
  renderAll();
}

async function saveAllChanges() {
  if (!state.course) return;

  // Sync quiz summary counts back to course.json metadata
  for (const ch of state.course.chapters) {
    for (const qm of ch.quizzes) {
      const q = state.quizzes.get(qm.id);
      if (q) {
        qm.title = q.title;
        qm.description = q.description;
        qm.itemCount = q.items.length;
        qm.figureCount = q.items.filter((i) => i.type === 'figure').length;
      }
    }
  }

  try {
    let savedFiles = 0;
    if (state.dirtyCourse || !repo.isConnected) {
      await repo.writeJson('data/course.json', state.course);
      state.dirtyCourse = false;
      savedFiles += 1;
    }

    const toSave = state.dirtyQuizIds.size
      ? Array.from(state.dirtyQuizIds)
      : state.activeQuizId
        ? [state.activeQuizId]
        : [];

    for (const qId of toSave) {
      const q = state.quizzes.get(qId);
      const qMeta = findQuizMeta(qId);
      if (q && qMeta) {
        await repo.writeJson(qMeta.file, q);
        state.dirtyQuizIds.delete(qId);
        savedFiles += 1;
      }
    }

    updateSaveButton();
    if (repo.isConnected) {
      showToast(`Saved ${savedFiles} file${savedFiles === 1 ? '' : 's'} straight to "${repo.folderName}". Ready to commit & push!`, 'success');
    } else {
      showToast(`Downloaded ${savedFiles} JSON file(s). Connect your local folder in Chrome/Edge for 1-click disk saving.`, 'info');
    }
  } catch (err) {
    showToast(`Save error: ${err.message}`, 'error');
  }
}

function findQuizMeta(quizId) {
  for (const ch of state.course.chapters) {
    const found = ch.quizzes.find((q) => q.id === quizId);
    if (found) return found;
  }
  return null;
}

function cleanupActiveEditor() {
  if (state.activeEditorCleanup) {
    state.activeEditorCleanup.destroy();
    state.activeEditorCleanup = null;
  }
}

function renderAll() {
  renderSidebar();
  renderMain();
  updateSaveButton();
}

function renderSidebar() {
  sidebarEl.innerHTML = '';

  const courseBtn = document.createElement('button');
  courseBtn.type = 'button';
  courseBtn.className = `tree-quiz-btn${state.view === 'course' ? ' is-active' : ''}`;
  courseBtn.textContent = '⚙️ Course & Chapter Settings';
  courseBtn.addEventListener('click', () => {
    state.view = 'course';
    renderAll();
  });
  sidebarEl.appendChild(courseBtn);

  const chHeader = document.createElement('div');
  chHeader.className = 'sidebar-section-title';
  const chLbl = document.createElement('span');
  chLbl.textContent = 'Chapters & Quizzes';
  const addChBtn = document.createElement('button');
  addChBtn.type = 'button';
  addChBtn.className = 'btn btn-ghost btn-sm';
  addChBtn.style.minHeight = '26px';
  addChBtn.style.padding = '2px 7px';
  addChBtn.textContent = '+ Chapter';
  addChBtn.addEventListener('click', () => {
    const nextNum = state.course.chapters.length + 1;
    const title = prompt('Chapter title:', `Chapter ${nextNum}`);
    if (!title) return;
    state.course.chapters.push({
      id: `ch-${nextNum}-${Date.now().toString(36).slice(-3)}`,
      number: nextNum,
      title: title.trim(),
      description: '',
      quizzes: [],
    });
    state.dirtyCourse = true;
    renderAll();
  });
  chHeader.append(chLbl, addChBtn);
  sidebarEl.appendChild(chHeader);

  for (const ch of state.course.chapters) {
    const chBox = document.createElement('div');
    chBox.className = 'tree-chapter';

    const row = document.createElement('div');
    row.className = 'tree-chapter-header';
    const chName = document.createElement('button');
    chName.type = 'button';
    chName.className = 'btn btn-ghost btn-sm';
    chName.style.minHeight = '24px';
    chName.style.padding = '2px 4px';
    chName.style.fontWeight = '700';
    chName.style.textAlign = 'left';
    chName.style.justifyContent = 'flex-start';
    chName.title = 'Edit chapter details';
    chName.textContent = `Ch ${ch.number}: ${ch.title}`;
    chName.addEventListener('click', () => {
      state.view = 'course';
      renderAll();
      setTimeout(() => {
        const el = document.getElementById(`chapter-card-${ch.id}`);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 30);
    });

    const addQBtn = document.createElement('button');
    addQBtn.type = 'button';
    addQBtn.className = 'btn btn-ghost btn-sm';
    addQBtn.style.minHeight = '24px';
    addQBtn.style.padding = '2px 6px';
    addQBtn.title = `Add quiz to Chapter ${ch.number}`;
    addQBtn.textContent = '+ Quiz';
    addQBtn.addEventListener('click', () => createQuizInChapter(ch));

    row.append(chName, addQBtn);
    chBox.appendChild(row);

    for (const qm of ch.quizzes) {
      const q = state.quizzes.get(qm.id);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `tree-quiz-btn${state.view === 'quiz' && state.activeQuizId === qm.id ? ' is-active' : ''}`;

      const nameSpan = document.createElement('span');
      nameSpan.textContent = q ? q.title : qm.title;
      nameSpan.style.overflow = 'hidden';
      nameSpan.style.textOverflow = 'ellipsis';
      nameSpan.style.whiteSpace = 'nowrap';

      const countBadge = document.createElement('span');
      countBadge.className = 'badge tabular';
      countBadge.textContent = String(q ? q.items.length : 0);

      btn.append(nameSpan, countBadge);
      btn.addEventListener('click', () => {
        state.view = 'quiz';
        state.activeChapterId = ch.id;
        state.activeQuizId = qm.id;
        state.activeItemIndex = 0;
        renderAll();
      });
      chBox.appendChild(btn);
    }

    sidebarEl.appendChild(chBox);
  }
}

function createQuizInChapter(chapter) {
  const title = prompt(`New quiz title for Chapter ${chapter.number}:`, 'New Self-Test');
  if (!title) return;
  const id = `${slugify(`ch${chapter.number}-${title}`, 'quiz')}-${Date.now().toString(36).slice(-3)}`;
  const file = `data/quizzes/${id}.json`;
  const quiz = normalizeQuiz({
    id,
    title: title.trim(),
    chapterId: chapter.id,
    description: '',
    shuffleQuestions: true,
    items: [createEmptyFigureItem()],
  });

  chapter.quizzes.push({
    id,
    title: quiz.title,
    file,
    description: '',
    itemCount: 1,
    figureCount: 1,
  });

  state.quizzes.set(id, quiz);
  state.dirtyCourse = true;
  state.dirtyQuizIds.add(id);
  state.view = 'quiz';
  state.activeChapterId = chapter.id;
  state.activeQuizId = id;
  state.activeItemIndex = 0;
  renderAll();
}

function renderMain() {
  cleanupActiveEditor();
  mainEl.innerHTML = '';

  if (!repo.isConnected && supportsDirectoryPicker()) {
    const tip = document.createElement('div');
    tip.className = 'connect-tip-banner';
    const msg = document.createElement('span');
    msg.textContent = 'Tip: Connect your local quizzes folder so uploaded figures and quiz/course edits save directly into your project—no manual downloads or JSON editing needed.';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-primary btn-sm';
    btn.textContent = 'Open Local Repo Folder';
    btn.addEventListener('click', () => connectBtn.click());
    tip.append(msg, btn);
    mainEl.appendChild(tip);
  }

  if (state.view === 'course') {
    renderCourseSettingsView();
    return;
  }

  const quiz = state.quizzes.get(state.activeQuizId);
  if (!quiz) {
    const empty = document.createElement('div');
    empty.className = 'card card-padded';
    empty.textContent = 'Select a quiz from the sidebar or create a new one.';
    mainEl.appendChild(empty);
    return;
  }

  // Quiz Header & Settings Card
  const headerCard = document.createElement('div');
  headerCard.className = 'card editor-header-card';

  const topActions = document.createElement('div');
  topActions.style.display = 'flex';
  topActions.style.justifyContent = 'space-between';
  topActions.style.alignItems = 'center';
  topActions.style.flexWrap = 'wrap';
  topActions.style.gap = '10px';

  const heading = document.createElement('h2');
  heading.textContent = quiz.title || 'Untitled Quiz';

  const btnGroup = document.createElement('div');
  btnGroup.style.display = 'flex';
  btnGroup.style.gap = '8px';
  btnGroup.style.flexWrap = 'wrap';

  const previewBtn = document.createElement('button');
  previewBtn.type = 'button';
  previewBtn.className = 'btn btn-soft btn-sm';
  previewBtn.textContent = '▶ Preview as Student';
  previewBtn.addEventListener('click', () => openLivePreview(quiz));

  const exportBtn = document.createElement('button');
  exportBtn.type = 'button';
  exportBtn.className = 'btn btn-sm';
  exportBtn.textContent = '⬇ Export (Word / Canvas)';
  exportBtn.addEventListener('click', openExportModal);

  const batchFigBtn = document.createElement('button');
  batchFigBtn.type = 'button';
  batchFigBtn.className = 'btn btn-primary btn-sm';
  batchFigBtn.textContent = '⚡ Batch Upload Figures';
  batchFigBtn.addEventListener('click', openBatchFiguresModal);

  const bulkBtn = document.createElement('button');
  bulkBtn.type = 'button';
  bulkBtn.className = 'btn btn-soft btn-sm';
  bulkBtn.textContent = '✨ AI Bulk Import Questions';
  bulkBtn.addEventListener('click', openBulkImportModal);

  const delQuizBtn = document.createElement('button');
  delQuizBtn.type = 'button';
  delQuizBtn.className = 'btn btn-danger btn-sm';
  delQuizBtn.textContent = 'Delete Quiz';
  delQuizBtn.addEventListener('click', () => deleteActiveQuiz(quiz));

  btnGroup.append(previewBtn, exportBtn, batchFigBtn, bulkBtn, delQuizBtn);
  topActions.append(heading, btnGroup);

  const metaGrid = document.createElement('div');
  metaGrid.className = 'editor-grid-2';

  // Chapter selector so instructor can move a quiz between chapters easily
  const chapterField = document.createElement('div');
  chapterField.className = 'field';
  const chLbl = document.createElement('label');
  chLbl.textContent = 'Chapter';
  const chSel = document.createElement('select');
  chSel.className = 'select';
  for (const ch of state.course.chapters) {
    const o = document.createElement('option');
    o.value = ch.id;
    o.textContent = `Chapter ${ch.number}: ${ch.title}`;
    chSel.appendChild(o);
  }
  chSel.value = state.activeChapterId || quiz.chapterId || state.course.chapters[0]?.id || '';
  chSel.addEventListener('change', () => {
    const nextChId = chSel.value;
    if (!nextChId || nextChId === state.activeChapterId) return;
    let movedMeta = null;
    for (const ch of state.course.chapters) {
      const idx = ch.quizzes.findIndex((q) => q.id === quiz.id);
      if (idx !== -1) {
        [movedMeta] = ch.quizzes.splice(idx, 1);
        break;
      }
    }
    const targetCh = state.course.chapters.find((c) => c.id === nextChId);
    if (movedMeta && targetCh) {
      targetCh.quizzes.push(movedMeta);
      quiz.chapterId = nextChId;
      state.activeChapterId = nextChId;
      state.dirtyCourse = true;
      state.dirtyQuizIds.add(quiz.id);
      renderAll();
      showToast(`Moved quiz to Chapter ${targetCh.number}.`, 'success');
    }
  });
  chapterField.append(chLbl, chSel);

  metaGrid.append(
    makeTextField('Quiz Title', quiz.title, (v) => {
      quiz.title = v;
      heading.textContent = v || 'Untitled Quiz';
      state.dirtyQuizIds.add(quiz.id);
      state.dirtyCourse = true;
      renderSidebar();
      updateSaveButton();
    }),
    chapterField,
    makeTextField('Short Description', quiz.description, (v) => {
      quiz.description = v;
      state.dirtyQuizIds.add(quiz.id);
      state.dirtyCourse = true;
      updateSaveButton();
    }, 'e.g., Anterior & sagittal ventricular anatomy + CSF flow')
  );

  const shuffleRow = document.createElement('label');
  shuffleRow.className = 'checkbox-row';
  const shCb = document.createElement('input');
  shCb.type = 'checkbox';
  shCb.checked = quiz.shuffleQuestions !== false;
  shCb.addEventListener('change', () => {
    quiz.shuffleQuestions = shCb.checked;
    state.dirtyQuizIds.add(quiz.id);
    updateSaveButton();
  });
  const shTxt = document.createElement('span');
  shTxt.textContent = 'Randomize question order on each student attempt (recommended)';
  shuffleRow.append(shCb, shTxt);

  headerCard.append(topActions, metaGrid, shuffleRow);
  mainEl.appendChild(headerCard);

  // Item selector bar + Add item buttons
  const itemCard = document.createElement('div');
  itemCard.className = 'card';
  itemCard.style.overflow = 'hidden';

  const bar = document.createElement('div');
  bar.className = 'item-list-bar';

  let dragFromIdx = null;

  function reorderQuizItem(fromIdx, toIdx) {
    if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0 || fromIdx >= quiz.items.length || toIdx >= quiz.items.length) {
      return;
    }
    const activeObj = quiz.items[state.activeItemIndex];
    const [moved] = quiz.items.splice(fromIdx, 1);
    quiz.items.splice(toIdx, 0, moved);
    state.activeItemIndex = Math.max(0, quiz.items.indexOf(activeObj));
    state.dirtyQuizIds.add(quiz.id);
    updateSaveButton();
    renderMain();
  }

  quiz.items.forEach((it, idx) => {
    const pill = document.createElement('button');
    pill.type = 'button';
    pill.draggable = true;
    pill.className = `item-pill${idx === state.activeItemIndex ? ' is-active' : ''}`;
    pill.title = 'Click to edit • Drag to reorder';

    const grip = document.createElement('span');
    grip.className = 'drag-grip';
    grip.setAttribute('aria-hidden', 'true');
    grip.textContent = '⋮⋮';

    const icon = it.type === 'figure' ? '🖼️' : it.type === 'mcq' ? '☑️' : it.type === 'matching' ? '🔗' : '✍️';
    const shortTitle =
      it.type === 'figure'
        ? it.title || `Figure ${idx + 1}`
        : (it.prompt || `Question ${idx + 1}`).slice(0, 26);

    const lbl = document.createElement('span');
    lbl.textContent = `${icon} ${idx + 1}. ${shortTitle}`;
    pill.append(grip, lbl);

    pill.addEventListener('click', () => {
      state.activeItemIndex = idx;
      renderMain();
    });

    pill.addEventListener('dragstart', (e) => {
      dragFromIdx = idx;
      pill.classList.add('is-dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', String(idx));
    });

    pill.addEventListener('dragend', () => {
      dragFromIdx = null;
      pill.classList.remove('is-dragging');
      bar.querySelectorAll('.item-pill').forEach((p) => p.classList.remove('drop-before', 'drop-after'));
    });

    pill.addEventListener('dragover', (e) => {
      if (dragFromIdx === null || dragFromIdx === idx) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const rect = pill.getBoundingClientRect();
      const after = e.clientX > rect.left + rect.width / 2;
      pill.classList.toggle('drop-after', after);
      pill.classList.toggle('drop-before', !after);
    });

    pill.addEventListener('dragleave', () => {
      pill.classList.remove('drop-before', 'drop-after');
    });

    pill.addEventListener('drop', (e) => {
      e.preventDefault();
      if (dragFromIdx === null || dragFromIdx === idx) return;
      const rect = pill.getBoundingClientRect();
      const after = e.clientX > rect.left + rect.width / 2;
      let targetIdx = after ? idx + 1 : idx;
      if (dragFromIdx < targetIdx) targetIdx -= 1;
      reorderQuizItem(dragFromIdx, targetIdx);
    });

    bar.appendChild(pill);
  });

  // Add buttons
  const addBar = document.createElement('div');
  addBar.style.marginLeft = 'auto';
  addBar.style.display = 'flex';
  addBar.style.gap = '6px';
  addBar.style.flexWrap = 'wrap';

  const adders = [
    ['+ Figure', createEmptyFigureItem],
    ['+ MCQ', createEmptyMcqItem],
    ['+ Recall', createEmptyShortAnswerItem],
    ['+ Matching', createEmptyMatchingItem],
  ];
  for (const [label, factory] of adders) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn btn-sm';
    b.textContent = label;
    b.addEventListener('click', () => {
      quiz.items.push(factory());
      state.activeItemIndex = quiz.items.length - 1;
      state.dirtyQuizIds.add(quiz.id);
      state.dirtyCourse = true;
      renderAll();
    });
    addBar.appendChild(b);
  }
  bar.appendChild(addBar);
  itemCard.appendChild(bar);

  // Active Item Editor Host
  const editorBody = document.createElement('div');
  editorBody.style.padding = '18px 20px';

  if (quiz.items.length === 0) {
    const empty = document.createElement('p');
    empty.style.color = 'var(--ink-muted)';
    empty.textContent = 'This quiz has no items yet. Click "+ Figure", "+ MCQ", "+ Recall", or "AI Bulk Import Questions" above.';
    editorBody.appendChild(empty);
  } else {
    if (state.activeItemIndex >= quiz.items.length) state.activeItemIndex = quiz.items.length - 1;
    const activeItem = quiz.items[state.activeItemIndex];

    const itemToolbar = document.createElement('div');
    itemToolbar.style.display = 'flex';
    itemToolbar.style.justifyContent = 'space-between';
    itemToolbar.style.alignItems = 'center';
    itemToolbar.style.marginBottom = '14px';
    itemToolbar.style.gap = '8px';

    const typeTag = document.createElement('span');
    typeTag.className = 'badge badge-accent';
    typeTag.textContent = `Item ${state.activeItemIndex + 1} of ${quiz.items.length} • ${activeItem.type.toUpperCase()}`;

    const rightControls = document.createElement('div');
    rightControls.style.display = 'flex';
    rightControls.style.gap = '6px';
    rightControls.style.alignItems = 'center';

    const moveLeftBtn = document.createElement('button');
    moveLeftBtn.type = 'button';
    moveLeftBtn.className = 'btn btn-sm';
    moveLeftBtn.textContent = '← Move Earlier';
    moveLeftBtn.disabled = state.activeItemIndex === 0;
    moveLeftBtn.addEventListener('click', () => reorderQuizItem(state.activeItemIndex, state.activeItemIndex - 1));

    const moveRightBtn = document.createElement('button');
    moveRightBtn.type = 'button';
    moveRightBtn.className = 'btn btn-sm';
    moveRightBtn.textContent = 'Move Later →';
    moveRightBtn.disabled = state.activeItemIndex >= quiz.items.length - 1;
    moveRightBtn.addEventListener('click', () => reorderQuizItem(state.activeItemIndex, state.activeItemIndex + 1));

    const delItemBtn = document.createElement('button');
    delItemBtn.type = 'button';
    delItemBtn.className = 'btn btn-danger btn-sm';
    delItemBtn.textContent = 'Remove Item';
    delItemBtn.addEventListener('click', () => {
      if (!confirm('Remove this item from the quiz?')) return;
      quiz.items.splice(state.activeItemIndex, 1);
      state.activeItemIndex = Math.max(0, state.activeItemIndex - 1);
      state.dirtyQuizIds.add(quiz.id);
      state.dirtyCourse = true;
      renderAll();
    });

    rightControls.append(moveLeftBtn, moveRightBtn, delItemBtn);
    itemToolbar.append(typeTag, rightControls);
    editorBody.appendChild(itemToolbar);

    const mountHost = document.createElement('div');
    editorBody.appendChild(mountHost);

    const markDirty = () => {
      state.dirtyQuizIds.add(quiz.id);
      state.dirtyCourse = true;
      updateSaveButton();
    };

    if (activeItem.type === 'figure') {
      state.activeEditorCleanup = renderFigureEditor(mountHost, {
        item: activeItem,
        course: state.course,
        repo,
        getGeminiSettings: loadStudioSettings,
        onChange: markDirty,
        onToast: showToast,
        onOpenSettings: openSettingsModal,
      });
    } else {
      renderQuestionEditor(mountHost, {
        item: activeItem,
        onChange: markDirty,
      });
    }
  }

  itemCard.appendChild(editorBody);
  mainEl.appendChild(itemCard);
}

function renderCourseSettingsView() {
  const c = state.course;

  const infoCard = document.createElement('div');
  infoCard.className = 'card card-padded';
  infoCard.style.display = 'flex';
  infoCard.style.flexDirection = 'column';
  infoCard.style.gap = '14px';

  const h2 = document.createElement('h2');
  h2.textContent = 'Course Settings';

  const markCourseDirty = () => {
    state.dirtyCourse = true;
    updateSaveButton();
  };

  const grid1 = document.createElement('div');
  grid1.className = 'editor-grid-2';
  grid1.append(
    makeTextField('Course Title', c.title, (v) => { c.title = v; markCourseDirty(); }),
    makeTextField('Course Code', c.code, (v) => { c.code = v; markCourseDirty(); }, 'e.g., NEUR 210'),
    makeTextField('Instructor', c.instructor, (v) => { c.instructor = v; markCourseDirty(); }),
    makeTextField('Term / Semester', c.term, (v) => { c.term = v; markCourseDirty(); }, 'e.g., Fall 2026')
  );

  const descField = document.createElement('div');
  descField.className = 'field';
  const dLbl = document.createElement('label');
  dLbl.textContent = 'Course Description (shown to students on the home banner)';
  const dTa = document.createElement('textarea');
  dTa.className = 'textarea';
  dTa.value = c.description || '';
  dTa.addEventListener('input', () => { c.description = dTa.value; markCourseDirty(); });
  descField.append(dLbl, dTa);

  infoCard.append(h2, grid1, descField);
  mainEl.appendChild(infoCard);

  // CC Attribution Presets Card
  const presetCard = document.createElement('div');
  presetCard.className = 'card card-padded';
  presetCard.style.display = 'flex';
  presetCard.style.flexDirection = 'column';
  presetCard.style.gap = '12px';

  const pHead = document.createElement('div');
  pHead.style.display = 'flex';
  pHead.style.justifyContent = 'space-between';
  pHead.style.alignItems = 'center';

  const pTitle = document.createElement('h3');
  pTitle.textContent = 'Reusable CC Attribution Presets';
  const addPresetBtn = document.createElement('button');
  addPresetBtn.type = 'button';
  addPresetBtn.className = 'btn btn-primary btn-sm';
  addPresetBtn.textContent = '+ Add Textbook Preset';
  addPresetBtn.addEventListener('click', () => {
    c.attributionPresets.push({
      id: makeId('preset'),
      name: 'New Textbook Source',
      citation: '',
      license: 'CC BY 4.0',
      licenseUrl: getLicenseUrl('CC BY 4.0'),
      sourceUrl: '',
    });
    markCourseDirty();
    renderMain();
  });
  pHead.append(pTitle, addPresetBtn);

  const pHint = document.createElement('p');
  pHint.style.fontSize = '0.86rem';
  pHint.style.color = 'var(--ink-muted)';
  pHint.textContent = 'Save open-access textbook citations once here so you can tag every figure in 1 click.';

  presetCard.append(pHead, pHint);

  c.attributionPresets.forEach((preset) => {
    const box = document.createElement('div');
    box.className = 'preset-card';

    const top = document.createElement('div');
    top.className = 'editor-grid-2';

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
    licSel.value = preset.license || 'CC BY 4.0';
    licSel.addEventListener('change', () => {
      preset.license = licSel.value;
      preset.licenseUrl = getLicenseUrl(licSel.value);
      markCourseDirty();
    });
    licField.append(licLbl, licSel);

    top.append(
      makeTextField('Preset Short Name', preset.name, (v) => { preset.name = v; markCourseDirty(); }),
      licField
    );

    const cit = makeTextField('Full Citation', preset.citation, (v) => { preset.citation = v; markCourseDirty(); });
    const url = makeTextField('Textbook URL (optional)', preset.sourceUrl, (v) => { preset.sourceUrl = v; markCourseDirty(); });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-danger btn-sm';
    delBtn.style.alignSelf = 'flex-start';
    delBtn.textContent = 'Delete Preset';
    delBtn.addEventListener('click', () => {
      c.attributionPresets = c.attributionPresets.filter((p) => p.id !== preset.id);
      markCourseDirty();
      renderMain();
    });

    box.append(top, cit, url, delBtn);
    presetCard.appendChild(box);
  });

  mainEl.appendChild(presetCard);

  // Live Class Review (Firebase) Configuration Card
  const fbCard = document.createElement('div');
  fbCard.className = 'card card-padded';
  fbCard.style.display = 'flex';
  fbCard.style.flexDirection = 'column';
  fbCard.style.gap = '12px';

  const fbHead = document.createElement('div');
  fbHead.style.display = 'flex';
  fbHead.style.justifyContent = 'space-between';
  fbHead.style.alignItems = 'center';
  fbHead.style.flexWrap = 'wrap';
  fbHead.style.gap = '8px';

  const fbTitle = document.createElement('h3');
  fbTitle.textContent = 'Live Class Review (Firebase Setup)';

  const openLiveLink = document.createElement('a');
  openLiveLink.href = 'live.html';
  openLiveLink.className = 'btn btn-soft btn-sm';
  openLiveLink.textContent = 'Open Live Class Review ↗';
  fbHead.append(fbTitle, openLiveLink);

  const fbHint = document.createElement('p');
  fbHint.style.fontSize = '0.86rem';
  fbHint.style.color = 'var(--ink-muted)';
  fbHint.textContent = 'Optional: Paste your public Firebase Web App config here (from Firebase Console → Project Settings) to enable QR-code classroom polling across phones. Security is enforced by firestore.rules, so this public web config is safe in course.json.';

  const fbObj = c.firebase || { apiKey: '', authDomain: '', projectId: '', appId: '' };

  function syncFirebaseField(key, val) {
    fbObj[key] = val.trim();
    if (fbObj.apiKey && fbObj.projectId && fbObj.appId) {
      c.firebase = {
        apiKey: fbObj.apiKey,
        authDomain: fbObj.authDomain || `${fbObj.projectId}.firebaseapp.com`,
        projectId: fbObj.projectId,
        appId: fbObj.appId,
      };
    } else if (!fbObj.apiKey && !fbObj.projectId && !fbObj.appId) {
      c.firebase = null;
    } else {
      c.firebase = { ...fbObj };
    }
    markCourseDirty();
  }

  // Smart paste box: paste the whole firebaseConfig = { ... } snippet from Firebase Console
  const pasteField = document.createElement('div');
  pasteField.className = 'field';
  const pasteLbl = document.createElement('label');
  pasteLbl.textContent = 'Quick Paste: Paste firebaseConfig snippet from Firebase Console';
  const pasteTa = document.createElement('textarea');
  pasteTa.className = 'textarea';
  pasteTa.style.minHeight = '70px';
  pasteTa.style.fontFamily = 'var(--font-mono)';
  pasteTa.style.fontSize = '0.8rem';
  pasteTa.placeholder = 'Paste const firebaseConfig = { apiKey: "...", projectId: "...", appId: "..." }; and fields below will fill automatically.';
  pasteTa.addEventListener('input', () => {
    const raw = pasteTa.value;
    const grab = (k) => {
      const m = raw.match(new RegExp(`${k}["']?\\s*:\\s*["']([^"']+)["']`));
      return m ? m[1] : '';
    };
    const apiKey = grab('apiKey');
    const authDomain = grab('authDomain');
    const projectId = grab('projectId');
    const appId = grab('appId');
    if (apiKey || projectId || appId) {
      if (apiKey) syncFirebaseField('apiKey', apiKey);
      if (authDomain) syncFirebaseField('authDomain', authDomain);
      if (projectId) syncFirebaseField('projectId', projectId);
      if (appId) syncFirebaseField('appId', appId);
      renderMain();
      showToast('Parsed Firebase config! Click Save Changes to write it to course.json.', 'success');
    }
  });
  pasteField.append(pasteLbl, pasteTa);

  const fbGrid = document.createElement('div');
  fbGrid.className = 'editor-grid-2';
  fbGrid.append(
    makeTextField('Firebase API Key', fbObj.apiKey || '', (v) => syncFirebaseField('apiKey', v), 'AIza...'),
    makeTextField('Project ID', fbObj.projectId || '', (v) => syncFirebaseField('projectId', v), 'my-course-polls'),
    makeTextField('App ID', fbObj.appId || '', (v) => syncFirebaseField('appId', v), '1:123456:web:...'),
    makeTextField('Auth Domain (optional)', fbObj.authDomain || '', (v) => syncFirebaseField('authDomain', v), 'my-course-polls.firebaseapp.com')
  );

  fbCard.append(fbHead, fbHint, pasteField, fbGrid);
  mainEl.appendChild(fbCard);

  // Chapters Manager Card
  const chCard = document.createElement('div');
  chCard.className = 'card card-padded';
  chCard.style.display = 'flex';
  chCard.style.flexDirection = 'column';
  chCard.style.gap = '12px';

  const chHeaderRow = document.createElement('div');
  chHeaderRow.style.display = 'flex';
  chHeaderRow.style.justifyContent = 'space-between';
  chHeaderRow.style.alignItems = 'center';

  const chHead = document.createElement('h3');
  chHead.textContent = 'Chapters & Quiz Organization';

  const addChBtn = document.createElement('button');
  addChBtn.type = 'button';
  addChBtn.className = 'btn btn-primary btn-sm';
  addChBtn.textContent = '+ Add Chapter';
  addChBtn.addEventListener('click', () => {
    const nextNum = c.chapters.length + 1;
    c.chapters.push({
      id: `ch-${nextNum}-${Date.now().toString(36).slice(-3)}`,
      number: nextNum,
      title: `Chapter ${nextNum}`,
      description: '',
      quizzes: [],
    });
    markCourseDirty();
    renderAll();
  });
  chHeaderRow.append(chHead, addChBtn);
  chCard.appendChild(chHeaderRow);

  c.chapters.forEach((ch, idx) => {
    const cardBox = document.createElement('div');
    cardBox.id = `chapter-card-${ch.id}`;
    cardBox.className = 'preset-card';

    const row = document.createElement('div');
    row.style.display = 'flex';
    row.style.alignItems = 'end';
    row.style.flexWrap = 'wrap';
    row.style.gap = '10px';

    const numF = makeTextField('Ch #', String(ch.number), (v) => {
      ch.number = Number(v) || idx + 1;
      markCourseDirty();
      renderSidebar();
    });
    numF.style.width = '76px';

    const titleF = makeTextField('Chapter Title', ch.title, (v) => {
      ch.title = v;
      markCourseDirty();
      renderSidebar();
    });
    titleF.style.flex = '1';
    titleF.style.minWidth = '200px';

    const upBtn = document.createElement('button');
    upBtn.type = 'button';
    upBtn.className = 'btn btn-sm';
    upBtn.textContent = '↑';
    upBtn.title = 'Move chapter up';
    upBtn.disabled = idx === 0;
    upBtn.addEventListener('click', () => {
      const [moved] = c.chapters.splice(idx, 1);
      c.chapters.splice(idx - 1, 0, moved);
      markCourseDirty();
      renderAll();
    });

    const downBtn = document.createElement('button');
    downBtn.type = 'button';
    downBtn.className = 'btn btn-sm';
    downBtn.textContent = '↓';
    downBtn.title = 'Move chapter down';
    downBtn.disabled = idx >= c.chapters.length - 1;
    downBtn.addEventListener('click', () => {
      const [moved] = c.chapters.splice(idx, 1);
      c.chapters.splice(idx + 1, 0, moved);
      markCourseDirty();
      renderAll();
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-danger btn-sm';
    delBtn.textContent = 'Remove';
    delBtn.disabled = ch.quizzes.length > 0;
    delBtn.title = ch.quizzes.length > 0 ? 'Delete or move quizzes in this chapter first' : 'Remove chapter';
    delBtn.addEventListener('click', () => {
      c.chapters.splice(idx, 1);
      markCourseDirty();
      renderAll();
    });

    row.append(numF, titleF, upBtn, downBtn, delBtn);

    const chDesc = makeTextField('Chapter Description (optional)', ch.description || '', (v) => {
      ch.description = v;
      markCourseDirty();
    }, 'Brief summary of chapter topics');

    cardBox.append(row, chDesc);

    // Show quizzes inside this chapter with quick reorder arrows
    if (ch.quizzes.length > 0) {
      const qListWrap = document.createElement('div');
      qListWrap.style.display = 'flex';
      qListWrap.style.flexDirection = 'column';
      qListWrap.style.gap = '6px';
      qListWrap.style.marginTop = '4px';

      ch.quizzes.forEach((qm, qIdx) => {
        const qRow = document.createElement('div');
        qRow.style.display = 'flex';
        qRow.style.alignItems = 'center';
        qRow.style.justifyContent = 'space-between';
        qRow.style.gap = '8px';
        qRow.style.padding = '6px 10px';
        qRow.style.background = 'var(--bg-surface)';
        qRow.style.border = '1px solid var(--border)';
        qRow.style.borderRadius = '8px';

        const qLabel = document.createElement('span');
        qLabel.style.fontSize = '0.86rem';
        qLabel.style.fontWeight = '600';
        const loadedQ = state.quizzes.get(qm.id);
        qLabel.textContent = `${qIdx + 1}. ${loadedQ ? loadedQ.title : qm.title}`;

        const qBtns = document.createElement('div');
        qBtns.style.display = 'flex';
        qBtns.style.gap = '4px';

        const qUp = document.createElement('button');
        qUp.type = 'button';
        qUp.className = 'btn btn-ghost btn-sm';
        qUp.style.minHeight = '28px';
        qUp.textContent = '↑';
        qUp.disabled = qIdx === 0;
        qUp.addEventListener('click', () => {
          const [m] = ch.quizzes.splice(qIdx, 1);
          ch.quizzes.splice(qIdx - 1, 0, m);
          markCourseDirty();
          renderAll();
        });

        const qDown = document.createElement('button');
        qDown.type = 'button';
        qDown.className = 'btn btn-ghost btn-sm';
        qDown.style.minHeight = '28px';
        qDown.textContent = '↓';
        qDown.disabled = qIdx >= ch.quizzes.length - 1;
        qDown.addEventListener('click', () => {
          const [m] = ch.quizzes.splice(qIdx, 1);
          ch.quizzes.splice(qIdx + 1, 0, m);
          markCourseDirty();
          renderAll();
        });

        const qEdit = document.createElement('button');
        qEdit.type = 'button';
        qEdit.className = 'btn btn-soft btn-sm';
        qEdit.style.minHeight = '28px';
        qEdit.textContent = 'Open Quiz';
        qEdit.addEventListener('click', () => {
          state.view = 'quiz';
          state.activeChapterId = ch.id;
          state.activeQuizId = qm.id;
          state.activeItemIndex = 0;
          renderAll();
        });

        qBtns.append(qUp, qDown, qEdit);
        qRow.append(qLabel, qBtns);
        qListWrap.appendChild(qRow);
      });
      cardBox.appendChild(qListWrap);
    }

    chCard.appendChild(cardBox);
  });

  mainEl.appendChild(chCard);
}

async function deleteActiveQuiz(quiz) {
  if (!confirm(`Delete quiz "${quiz.title}"?`)) return;
  const qMeta = findQuizMeta(quiz.id);
  for (const ch of state.course.chapters) {
    ch.quizzes = ch.quizzes.filter((q) => q.id !== quiz.id);
  }
  state.quizzes.delete(quiz.id);
  state.dirtyQuizIds.delete(quiz.id);
  state.dirtyCourse = true;
  if (qMeta && repo.isConnected) {
    await repo.deleteFile(qMeta.file);
  }
  state.activeQuizId = null;
  state.view = 'course';
  renderAll();
  showToast('Quiz removed.', 'info');
}

/* ---------------- Modals: Settings, Bulk AI Import, Live Preview ---------------- */

function openSettingsModal() {
  const s = loadStudioSettings();
  document.getElementById('gemini-api-key-input').value = s.geminiApiKey;
  document.getElementById('gemini-model-input').value = s.geminiModel;
  document.getElementById('gemini-test-status').textContent = '';
  settingsDialog.showModal();
}

function openBulkImportModal() {
  document.getElementById('bulk-import-text').value = '';
  document.getElementById('bulk-import-status').textContent = '';
  bulkDialog.showModal();
}

function openLivePreview(quiz) {
  const host = document.getElementById('preview-modal-body');
  if (state.previewCleanup) {
    state.previewCleanup.destroy();
    state.previewCleanup = null;
  }
  const entries = quiz.items.map((item) => ({
    quizId: quiz.id,
    chapterTitle: 'Live Preview',
    item,
  }));
  state.previewCleanup = mountQuizSession(host, {
    course: state.course,
    title: quiz.title,
    entries,
    shuffleItems: quiz.shuffleQuestions !== false,
    initialFigureMode: 'label',
    resolveImageUrl: (p) => repo.resolveImageUrl(p),
    persistProgress: false,
    onExit: () => previewDialog.close(),
  });
  previewDialog.showModal();
}

function makeTextField(labelText, value, onInput, placeholder = '') {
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

/* ---------------- Wire Up Top-Level Events ---------------- */

connectBtn.addEventListener('click', async () => {
  try {
    const folder = await repo.connectFolder();
    showToast(`Connected to folder "${folder}". Loading course files...`, 'success');
    await loadWorkspaceData();

/* ---------------- Quiz Export (Word .docx & Canvas QTI .zip) ---------------- */

const exportStatusEl = document.getElementById('export-status');
const exportDocxBtn = document.getElementById('export-docx-btn');
const exportCanvasBtn = document.getElementById('export-canvas-btn');

function openExportModal() {
  const quiz = state.quizzes.get(state.activeQuizId);
  if (!quiz) return;
  exportStatusEl.textContent = '';
  document.getElementById('export-quiz-title').textContent = `⬇ Export: ${quiz.title || 'Quiz'}`;
  exportDialog.showModal();
}

document.getElementById('close-export-modal').addEventListener('click', () => exportDialog.close());

exportDocxBtn.addEventListener('click', async () => {
  const quiz = state.quizzes.get(state.activeQuizId);
  if (!quiz) return;
  exportDocxBtn.disabled = true;
  exportCanvasBtn.disabled = true;
  exportStatusEl.style.color = 'var(--ink-muted)';
  exportStatusEl.textContent = 'Rendering figures & building Word document…';

  try {
    const blob = await exportQuizToDocx({
      course: state.course,
      quiz,
      resolveImageUrl: (p) => repo.resolveImageUrl(p),
      groupDuplicates: document.getElementById('export-group-dups').checked,
      includeWordBank: document.getElementById('export-docx-wordbank').checked,
      includeAnswerKey: document.getElementById('export-docx-key').checked,
      onProgress: (msg) => { exportStatusEl.textContent = msg; },
    });
    const fname = `${slugify(quiz.title || quiz.id, 'quiz')}.docx`;
    triggerDownload(blob, fname);
    exportStatusEl.style.color = 'var(--success)';
    exportStatusEl.textContent = `Downloaded ${fname}! Open directly in Microsoft Word or Google Docs.`;
    showToast(`Exported ${fname}`, 'success');
  } catch (err) {
    exportStatusEl.style.color = 'var(--danger)';
    exportStatusEl.textContent = `Word export failed: ${err.message}`;
  } finally {
    exportDocxBtn.disabled = false;
    exportCanvasBtn.disabled = false;
  }
});

exportCanvasBtn.addEventListener('click', async () => {
  const quiz = state.quizzes.get(state.activeQuizId);
  if (!quiz) return;
  exportDocxBtn.disabled = true;
  exportCanvasBtn.disabled = true;
  exportStatusEl.style.color = 'var(--ink-muted)';

  try {
    const figureFormat = document.getElementById('export-canvas-fig-mode').value;
    const quizType = document.getElementById('export-canvas-quiz-type').value;
    const groupDuplicates = document.getElementById('export-group-dups').checked;
    const includeMisspellings = document.getElementById('export-misspellings').checked;
    const useAiMisspellings = document.getElementById('export-ai-misspellings').checked;

    let aiMisspellingsMap = {};
    if (useAiMisspellings && includeMisspellings) {
      const { geminiApiKey, geminiModel } = loadStudioSettings();
      if (!geminiApiKey) {
        throw new Error('Add your Gemini API key in Studio Settings (or uncheck AI misspellings to use built-in spelling variants).');
      }
      const terms = [];
      for (const it of quiz.items || []) {
        if (it.type === 'figure') {
          for (const lbl of it.labels || []) if (lbl.text) terms.push(lbl.text);
        } else if (it.type === 'short-answer' && it.answer) {
          terms.push(it.answer);
        }
      }
      if (terms.length) {
        exportStatusEl.textContent = `Asking Gemini for common student misspellings (${terms.length} terms)…`;
        aiMisspellingsMap = await generateMisspellingsBatch({
          apiKey: geminiApiKey,
          model: geminiModel,
          terms,
        });
      }
    }

    exportStatusEl.textContent = 'Rendering masked figures & building Canvas QTI 1.2 package…';
    const blob = await exportQuizToCanvasQti({
      course: state.course,
      quiz,
      resolveImageUrl: (p) => repo.resolveImageUrl(p),
      figureFormat,
      quizType,
      groupDuplicates,
      includeMisspellings,
      aiMisspellingsMap,
      onProgress: (msg) => { exportStatusEl.textContent = msg; },
    });

    const fname = `${slugify(quiz.title || quiz.id, 'quiz')}-canvas-qti.zip`;
    triggerDownload(blob, fname);
    exportStatusEl.style.color = 'var(--success)';
    exportStatusEl.textContent = `Downloaded ${fname}! Import in Canvas → Settings → Import Course Content → QTI .zip file.`;
    showToast(`Exported ${fname}`, 'success');
  } catch (err) {
    exportStatusEl.style.color = 'var(--danger)';
    exportStatusEl.textContent = `Canvas export failed: ${err.message}`;
  } finally {
    exportDocxBtn.disabled = false;
    exportCanvasBtn.disabled = false;
  }
});
  } catch (err) {
    if (err.name !== 'AbortError') {
      showToast(err.message, 'error');
    }
  }
});

saveBtn.addEventListener('click', saveAllChanges);
settingsBtn.addEventListener('click', openSettingsModal);

document.getElementById('close-settings-modal').addEventListener('click', () => settingsDialog.close());
document.getElementById('settings-form').addEventListener('submit', (e) => {
  e.preventDefault();
  saveStudioSettings({
    geminiApiKey: document.getElementById('gemini-api-key-input').value.trim(),
    geminiModel: document.getElementById('gemini-model-input').value.trim() || 'gemini-3.5-flash-lite',
  });
  settingsDialog.close();
  showToast('Gemini settings saved locally in this browser.', 'success');
});

document.getElementById('test-gemini-key-btn').addEventListener('click', async () => {
  const statusEl = document.getElementById('gemini-test-status');
  const apiKey = document.getElementById('gemini-api-key-input').value.trim();
  const model = document.getElementById('gemini-model-input').value.trim() || 'gemini-3.6-flash';
  statusEl.textContent = 'Testing connection...';
  statusEl.style.color = 'var(--ink-muted)';
  try {
    await testGeminiKey({ apiKey, model });
    statusEl.textContent = `Connected! Model "${model}" responded cleanly.`;
    statusEl.style.color = 'var(--success)';
  } catch (err) {
    statusEl.textContent = err.message;
    statusEl.style.color = 'var(--danger)';
  }
});

document.getElementById('fetch-models-btn').addEventListener('click', async () => {
  const statusEl = document.getElementById('gemini-test-status');
  const apiKey = document.getElementById('gemini-api-key-input').value.trim();
  const picker = document.getElementById('gemini-model-picker');
  const modelInput = document.getElementById('gemini-model-input');
  statusEl.textContent = 'Loading available models from Google AI…';
  statusEl.style.color = 'var(--ink-muted)';
  try {
    const models = await listAvailableGeminiModels(apiKey);
    if (!models.length) throw new Error('No generateContent Gemini models returned for this key.');
    picker.innerHTML = '';
    const ph = document.createElement('option');
    ph.value = '';
    ph.textContent = `Select from ${models.length} available models…`;
    picker.appendChild(ph);
    for (const m of models) {
      const o = document.createElement('option');
      o.value = m.id;
      o.textContent = `${m.id} (${m.displayName})`;
      picker.appendChild(o);
    }
    picker.style.display = 'block';
    picker.onchange = () => {
      if (picker.value) modelInput.value = picker.value;
    };
    statusEl.textContent = `Found ${models.length} available models—pick one from the dropdown above.`;
    statusEl.style.color = 'var(--success)';
  } catch (err) {
    statusEl.textContent = err.message;
    statusEl.style.color = 'var(--danger)';
  }
});

document.getElementById('close-bulk-modal').addEventListener('click', () => bulkDialog.close());
document.getElementById('bulk-import-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const quiz = state.quizzes.get(state.activeQuizId);
  if (!quiz) return;
  const rawText = document.getElementById('bulk-import-text').value;
  const statusEl = document.getElementById('bulk-import-status');
  const submitBtn = document.getElementById('bulk-import-submit');
  const { geminiApiKey, geminiModel } = loadStudioSettings();

  if (!geminiApiKey) {
    bulkDialog.close();
    openSettingsModal();
    showToast('Add your Gemini API key in Settings first.', 'error');
    return;
  }

  submitBtn.disabled = true;
  statusEl.textContent = 'Parsing questions with Gemini…';
  statusEl.style.color = 'var(--ink-muted)';

  try {
    const parsedItems = await parseBulkQuestions({ apiKey: geminiApiKey, model: geminiModel, rawText });
    if (!parsedItems.length) {
      throw new Error('No questions could be parsed from that text.');
    }
    quiz.items.push(...parsedItems);
    state.activeItemIndex = quiz.items.length - parsedItems.length;
    state.dirtyQuizIds.add(quiz.id);
    state.dirtyCourse = true;
    bulkDialog.close();
    renderAll();
    showToast(`Imported ${parsedItems.length} question${parsedItems.length === 1 ? '' : 's'}! Review them below.`, 'success');
  } catch (err) {
    statusEl.textContent = err.message;
    statusEl.style.color = 'var(--danger)';
  } finally {
    submitBtn.disabled = false;
  }
});

document.getElementById('close-preview-modal').addEventListener('click', () => {
  if (state.previewCleanup) {
    state.previewCleanup.destroy();
    state.previewCleanup = null;
  }
  previewDialog.close();
});

/* ---------------- Batch Figure Upload & Auto-Detect ---------------- */

const batchState = {
  entries: [], // { id, file, thumbUrl, status: 'queued'|'working'|'done'|'warn'|'error', detail }
  running: false,
};

const batchDropzone = document.getElementById('batch-dropzone');
const batchFileInput = document.getElementById('batch-file-input');
const batchPresetSelect = document.getElementById('batch-preset-select');
const batchAutoDetectCb = document.getElementById('batch-autodetect-cb');
const batchFileListEl = document.getElementById('batch-file-list');
const batchSummaryEl = document.getElementById('batch-summary-status');
const batchClearBtn = document.getElementById('batch-clear-btn');
const batchRunBtn = document.getElementById('batch-run-btn');

function clearBatchEntries() {
  for (const e of batchState.entries) {
    if (e.thumbUrl) URL.revokeObjectURL(e.thumbUrl);
  }
  batchState.entries = [];
  batchSummaryEl.textContent = '';
  renderBatchList();
}

function addBatchFiles(fileList) {
  if (batchState.running) return;
  const files = Array.from(fileList || []).filter((f) => f.type.startsWith('image/'));
  if (!files.length) {
    showToast('Select PNG, JPG, or WebP image files.', 'error');
    return;
  }
  for (const file of files) {
    batchState.entries.push({
      id: makeId('bf'),
      file,
      thumbUrl: URL.createObjectURL(file),
      status: 'queued',
      detail: formatBytes(file.size),
    });
  }
  renderBatchList();
}

function renderBatchList() {
  batchFileListEl.innerHTML = '';
  batchRunBtn.disabled = batchState.running || batchState.entries.length === 0;
  batchClearBtn.disabled = batchState.running || batchState.entries.length === 0;
  batchRunBtn.textContent = batchState.running
    ? 'Processing Figures…'
    : batchState.entries.length > 0
      ? `Upload & Process ${batchState.entries.length} Figure${batchState.entries.length === 1 ? '' : 's'}`
      : 'Upload & Process Figures';

  for (const entry of batchState.entries) {
    const row = document.createElement('div');
    row.className = 'batch-file-row';

    const img = document.createElement('img');
    img.className = 'batch-thumb';
    img.src = entry.thumbUrl;
    img.alt = '';

    const info = document.createElement('div');
    info.className = 'batch-file-info';
    const name = document.createElement('div');
    name.className = 'batch-file-name';
    name.textContent = entry.file.name;
    const meta = document.createElement('div');
    meta.className = 'batch-file-meta';
    meta.textContent = entry.detail;
    info.append(name, meta);

    const statusBadge = document.createElement('span');
    if (entry.status === 'queued') {
      statusBadge.className = 'badge';
      statusBadge.textContent = 'Queued';
    } else if (entry.status === 'working') {
      statusBadge.className = 'badge badge-accent';
      statusBadge.textContent = 'Working…';
    } else if (entry.status === 'done') {
      statusBadge.className = 'badge badge-success';
      statusBadge.textContent = 'Ready';
    } else if (entry.status === 'warn') {
      statusBadge.className = 'badge badge-warn';
      statusBadge.textContent = 'Uploaded';
    } else {
      statusBadge.className = 'badge';
      statusBadge.style.background = 'var(--danger-soft)';
      statusBadge.style.color = 'var(--danger)';
      statusBadge.textContent = 'Failed';
    }

    row.append(img, info, statusBadge);

    if (!batchState.running && entry.status === 'queued') {
      const rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.className = 'btn btn-ghost btn-sm';
      rmBtn.style.minHeight = '28px';
      rmBtn.style.padding = '2px 7px';
      rmBtn.textContent = '✕';
      rmBtn.title = 'Remove from batch';
      rmBtn.addEventListener('click', () => {
        URL.revokeObjectURL(entry.thumbUrl);
        batchState.entries = batchState.entries.filter((x) => x.id !== entry.id);
        renderBatchList();
      });
      row.appendChild(rmBtn);
    }

    batchFileListEl.appendChild(row);
  }
}

function openBatchFiguresModal() {
  if (!state.quizzes.get(state.activeQuizId)) return;
  clearBatchEntries();

  batchPresetSelect.innerHTML = '';
  const noneOpt = document.createElement('option');
  noneOpt.value = '';
  noneOpt.textContent = '— No Preset —';
  batchPresetSelect.appendChild(noneOpt);
  for (const p of state.course.attributionPresets || []) {
    const o = document.createElement('option');
    o.value = p.id;
    o.textContent = `${p.name} (${p.license})`;
    batchPresetSelect.appendChild(o);
  }
  if (state.course.attributionPresets?.length) {
    batchPresetSelect.value = state.course.attributionPresets[0].id;
  }

  const { geminiApiKey } = loadStudioSettings();
  batchAutoDetectCb.checked = Boolean(geminiApiKey);

  batchDialog.showModal();
}

batchDropzone.addEventListener('click', () => {
  if (!batchState.running) batchFileInput.click();
});
batchFileInput.addEventListener('change', (e) => {
  if (e.target.files?.length) addBatchFiles(e.target.files);
  batchFileInput.value = '';
});
batchDropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  if (!batchState.running) batchDropzone.classList.add('is-dragover');
});
batchDropzone.addEventListener('dragleave', () => batchDropzone.classList.remove('is-dragover'));
batchDropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  batchDropzone.classList.remove('is-dragover');
  if (e.dataTransfer?.files?.length) addBatchFiles(e.dataTransfer.files);
});

batchClearBtn.addEventListener('click', clearBatchEntries);
document.getElementById('close-batch-modal').addEventListener('click', () => {
  if (batchState.running) return;
  clearBatchEntries();
  batchDialog.close();
});

batchRunBtn.addEventListener('click', async () => {
  const quiz = state.quizzes.get(state.activeQuizId);
  if (!quiz || !batchState.entries.length || batchState.running) return;

  const runDetect = batchAutoDetectCb.checked;
  const { geminiApiKey, geminiModel } = loadStudioSettings();
  if (runDetect && !geminiApiKey) {
    showToast('Add your Gemini API key in Settings (or uncheck Auto-Detect to upload images only).', 'error');
    openSettingsModal();
    return;
  }

  batchState.running = true;
  batchSummaryEl.textContent = '';
  renderBatchList();

  const chosenPreset = (state.course.attributionPresets || []).find((p) => p.id === batchPresetSelect.value);
  const createdItems = [];
  let detectedCount = 0;
  let detectFailures = 0;

  for (let i = 0; i < batchState.entries.length; i++) {
    const entry = batchState.entries[i];
    entry.status = 'working';
    entry.detail = 'Optimizing & saving WebP…';
    batchSummaryEl.textContent = `Processing ${i + 1} of ${batchState.entries.length}: ${entry.file.name}`;
    batchSummaryEl.style.color = 'var(--ink-muted)';
    renderBatchList();

    try {
      const opt = await optimizeFigureFile(entry.file, { maxDimension: 1800, quality: 0.86 });
      const baseSlug = slugify(entry.file.name.replace(/\.[^.]+$/, ''), 'figure');
      const filename = `${baseSlug}-${Date.now().toString(36).slice(-4)}.${opt.ext}`;
      const relPath = `assets/images/${filename}`;
      await repo.writeBinary(relPath, opt.blob);

      const newFig = createEmptyFigureItem();
      newFig.image = relPath;
      newFig.naturalWidth = opt.width;
      newFig.naturalHeight = opt.height;
      newFig.title = entry.file.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ');

      if (chosenPreset) {
        newFig.attribution.presetId = chosenPreset.id;
        newFig.attribution.citation = chosenPreset.citation;
        newFig.attribution.license = chosenPreset.license;
        newFig.attribution.licenseUrl = chosenPreset.licenseUrl || getLicenseUrl(chosenPreset.license);
        newFig.attribution.sourceUrl = chosenPreset.sourceUrl || '';
      }

      if (runDetect) {
        entry.detail = `Saved (${formatBytes(opt.optimizedBytes)}) • Detecting labels with Gemini…`;
        renderBatchList();
        try {
          const resolvedUrl = await repo.resolveImageUrl(relPath);
          const flat = await imageSrcToFlattenedBase64(resolvedUrl, { maxDimension: 1600 });
          const res = await detectFigureLabels({
            apiKey: geminiApiKey,
            model: geminiModel,
            base64: flat.base64,
            mimeType: flat.mimeType,
          });
          newFig.labels = res.labels;
          if (res.suggestedTitle) newFig.title = res.suggestedTitle;
          entry.status = 'done';
          entry.detail = `${formatBytes(opt.optimizedBytes)} • ${res.labels.length} label${res.labels.length === 1 ? '' : 's'} detected`;
          detectedCount += 1;
        } catch (detErr) {
          entry.status = 'warn';
          entry.detail = `Image uploaded (${formatBytes(opt.optimizedBytes)}), detect failed: ${detErr.message}`;
          detectFailures += 1;
        }
      } else {
        entry.status = 'done';
        entry.detail = `Optimized & saved (${formatBytes(opt.originalBytes)} → ${formatBytes(opt.optimizedBytes)})`;
      }

      createdItems.push(newFig);
    } catch (err) {
      entry.status = 'error';
      entry.detail = `Failed: ${err.message}`;
    }
    renderBatchList();
  }

  batchState.running = false;

  if (createdItems.length > 0) {
    // Replace empty initial placeholder figure if that's the only item in a fresh quiz
    const isOnlyBlankPlaceholder =
      quiz.items.length === 1 &&
      quiz.items[0].type === 'figure' &&
      !quiz.items[0].image &&
      quiz.items[0].labels.length === 0;

    if (isOnlyBlankPlaceholder) {
      quiz.items.splice(0, 1, ...createdItems);
      state.activeItemIndex = 0;
    } else {
      const firstNewIdx = quiz.items.length;
      quiz.items.push(...createdItems);
      state.activeItemIndex = firstNewIdx;
    }

    state.dirtyQuizIds.add(quiz.id);
    state.dirtyCourse = true;
    renderAll();

    if (detectFailures === 0) {
      clearBatchEntries();
      batchDialog.close();
      showToast(
        runDetect
          ? `Added ${createdItems.length} figure${createdItems.length === 1 ? '' : 's'} (${detectedCount} auto-detected)! Review each one using the item pills above.`
          : `Added ${createdItems.length} figure${createdItems.length === 1 ? '' : 's'} to the quiz!`,
        'success'
      );
    } else {
      batchSummaryEl.textContent = `Added ${createdItems.length} figures (${detectFailures} auto-detect warning${detectFailures === 1 ? '' : 's'}—you can retry Auto-Detect on them individually). Close this window to review.`;
      batchSummaryEl.style.color = 'var(--warn)';
      renderBatchList();
    }
  } else {
    batchSummaryEl.textContent = 'No figures could be processed. Check the errors above.';
    batchSummaryEl.style.color = 'var(--danger)';
    renderBatchList();
  }
});

loadWorkspaceData();

/* ---------------- Quiz Export (Word .docx & Canvas QTI .zip) ---------------- */

const exportStatusEl = document.getElementById('export-status');
const exportDocxBtn = document.getElementById('export-docx-btn');
const exportCanvasBtn = document.getElementById('export-canvas-btn');

function openExportModal() {
  const quiz = state.quizzes.get(state.activeQuizId);
  if (!quiz) return;
  exportStatusEl.textContent = '';
  document.getElementById('export-quiz-title').textContent = `⬇ Export: ${quiz.title || 'Quiz'}`;
  exportDialog.showModal();
}

document.getElementById('close-export-modal').addEventListener('click', () => exportDialog.close());

exportDocxBtn.addEventListener('click', async () => {
  const quiz = state.quizzes.get(state.activeQuizId);
  if (!quiz) return;
  exportDocxBtn.disabled = true;
  exportCanvasBtn.disabled = true;
  exportStatusEl.style.color = 'var(--ink-muted)';
  exportStatusEl.textContent = 'Rendering figures & building Word document…';

  try {
    const blob = await exportQuizToDocx({
      course: state.course,
      quiz,
      resolveImageUrl: (p) => repo.resolveImageUrl(p),
      groupDuplicates: document.getElementById('export-group-dups').checked,
      includeWordBank: document.getElementById('export-docx-wordbank').checked,
      includeAnswerKey: document.getElementById('export-docx-key').checked,
      onProgress: (msg) => { exportStatusEl.textContent = msg; },
    });
    const fname = `${slugify(quiz.title || quiz.id, 'quiz')}.docx`;
    triggerDownload(blob, fname);
    exportStatusEl.style.color = 'var(--success)';
    exportStatusEl.textContent = `Downloaded ${fname}! Open directly in Microsoft Word or Google Docs.`;
    showToast(`Exported ${fname}`, 'success');
  } catch (err) {
    exportStatusEl.style.color = 'var(--danger)';
    exportStatusEl.textContent = `Word export failed: ${err.message}`;
  } finally {
    exportDocxBtn.disabled = false;
    exportCanvasBtn.disabled = false;
  }
});

exportCanvasBtn.addEventListener('click', async () => {
  const quiz = state.quizzes.get(state.activeQuizId);
  if (!quiz) return;
  exportDocxBtn.disabled = true;
  exportCanvasBtn.disabled = true;
  exportStatusEl.style.color = 'var(--ink-muted)';

  try {
    const figureFormat = document.getElementById('export-canvas-fig-mode').value;
    const quizType = document.getElementById('export-canvas-quiz-type').value;
    const groupDuplicates = document.getElementById('export-group-dups').checked;
    const includeMisspellings = document.getElementById('export-misspellings').checked;
    const useAiMisspellings = document.getElementById('export-ai-misspellings').checked;

    let aiMisspellingsMap = {};
    if (useAiMisspellings && includeMisspellings) {
      const { geminiApiKey, geminiModel } = loadStudioSettings();
      if (!geminiApiKey) {
        throw new Error('Add your Gemini API key in Studio Settings (or uncheck AI misspellings to use built-in spelling variants).');
      }
      const terms = [];
      for (const it of quiz.items || []) {
        if (it.type === 'figure') {
          for (const lbl of it.labels || []) if (lbl.text) terms.push(lbl.text);
        } else if (it.type === 'short-answer' && it.answer) {
          terms.push(it.answer);
        }
      }
      if (terms.length) {
        exportStatusEl.textContent = `Asking Gemini for common student misspellings (${terms.length} terms)…`;
        aiMisspellingsMap = await generateMisspellingsBatch({
          apiKey: geminiApiKey,
          model: geminiModel,
          terms,
        });
      }
    }

    exportStatusEl.textContent = 'Rendering masked figures & building Canvas QTI 1.2 package…';
    const blob = await exportQuizToCanvasQti({
      course: state.course,
      quiz,
      resolveImageUrl: (p) => repo.resolveImageUrl(p),
      figureFormat,
      quizType,
      groupDuplicates,
      includeMisspellings,
      aiMisspellingsMap,
      onProgress: (msg) => { exportStatusEl.textContent = msg; },
    });

    const fname = `${slugify(quiz.title || quiz.id, 'quiz')}-canvas-qti.zip`;
    triggerDownload(blob, fname);
    exportStatusEl.style.color = 'var(--success)';
    exportStatusEl.textContent = `Downloaded ${fname}! Import in Canvas → Settings → Import Course Content → QTI .zip file.`;
    showToast(`Exported ${fname}`, 'success');
  } catch (err) {
    exportStatusEl.style.color = 'var(--danger)';
    exportStatusEl.textContent = `Canvas export failed: ${err.message}`;
  } finally {
    exportDocxBtn.disabled = false;
    exportCanvasBtn.disabled = false;
  }
});
