/**
 * Live Class Review App (live.html)
 * Supports:
 * - Student Join View (?room=XXXX or room-code entry) — 100% anonymous, mobile-first
 * - Instructor Presenter View — projector-ready figure/MCQ/pin/recall slides, QR code,
 *   live response counter, and Reveal Answer + Distribution Chart / Pin Heatmap
 * - Powered by Firebase Cloud Firestore + invisible Anonymous Auth (plus Local Demo Mode!)
 */

import {
  createDemoLiveClient,
  createFirestoreLiveClient,
  generateRoomCode,
} from '../shared/firebase-live.js';
import { createQrSvgElement } from '../shared/qr.js';
import { normalizeCourse, normalizeQuiz } from '../shared/schema.js';
import { aggregateSlideResponses, buildLiveDeck } from './live-engine.js';

const root = document.getElementById('live-app');
const headerTitle = document.getElementById('live-header-title');
const headerSub = document.getElementById('live-header-sub');
const toastStack = document.getElementById('toast-stack');

let course = null;
const quizCache = new Map();

function showToast(msg, kind = 'info') {
  const el = document.createElement('div');
  el.className = `toast${kind === 'success' ? ' is-success' : kind === 'error' ? ' is-error' : ''}`;
  el.textContent = msg;
  toastStack.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

async function loadCourseAndQuizzes() {
  const res = await fetch(`data/course.json?t=${Date.now()}`);
  if (!res.ok) throw new Error(`Could not load data/course.json (HTTP ${res.status})`);
  course = normalizeCourse(await res.json());

  if (headerTitle) headerTitle.textContent = `${course.title} — Live Review`;
  if (headerSub) headerSub.textContent = [course.code, 'Anonymous Classroom Polling'].filter(Boolean).join(' • ');
  document.title = `Live Review — ${course.title}`;

  const tasks = [];
  for (const ch of course.chapters) {
    for (const qm of ch.quizzes) {
      tasks.push(
        fetch(`${qm.file}?t=${Date.now()}`)
          .then((r) => (r.ok ? r.json() : null))
          .then((raw) => {
            if (raw) quizCache.set(qm.id, normalizeQuiz(raw));
          })
          .catch(() => {})
      );
    }
  }
  await Promise.all(tasks);
}

function buildJoinUrl(roomCode, isDemo = false) {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('room', roomCode);
  if (isDemo) url.searchParams.set('demo', '1');
  return url.toString();
}

/* ---------------- Landing View (Join or Start Presenter Session) ---------------- */

function renderLanding() {
  root.innerHTML = '';

  const hasFirebase = Boolean(course.firebase);

  const grid = document.createElement('div');
  grid.className = 'live-landing-grid';

  // Card 1: Student Join
  const joinCard = document.createElement('section');
  joinCard.className = 'live-role-card';

  const jBadge = document.createElement('span');
  jBadge.className = 'badge badge-accent';
  jBadge.style.alignSelf = 'flex-start';
  jBadge.textContent = 'For Students';

  const jH2 = document.createElement('h2');
  jH2.textContent = 'Join a Live Class Review';

  const jP = document.createElement('p');
  jP.style.color = 'var(--ink-muted)';
  jP.style.fontSize = '0.92rem';
  jP.textContent = 'Enter the 4-character room code shown on the screen (or scan the QR code). Responses are completely anonymous.';

  const joinForm = document.createElement('form');
  joinForm.style.display = 'flex';
  joinForm.style.flexDirection = 'column';
  joinForm.style.gap = '12px';

  const codeIn = document.createElement('input');
  codeIn.type = 'text';
  codeIn.className = 'input room-code-input';
  codeIn.placeholder = 'ABCD';
  codeIn.maxLength = 8;
  codeIn.autocomplete = 'off';

  const joinBtn = document.createElement('button');
  joinBtn.type = 'submit';
  joinBtn.className = 'btn btn-primary btn-lg';
  joinBtn.textContent = 'Join Room →';

  joinForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const rc = codeIn.value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (rc.length < 4) {
      showToast('Enter the 4-character room code from the projector.', 'error');
      return;
    }
    startStudentJoin(rc, !hasFirebase);
  });

  joinForm.append(codeIn, joinBtn);
  joinCard.append(jBadge, jH2, jP, joinForm);

  // Card 2: Instructor Presenter Setup
  const hostCard = document.createElement('section');
  hostCard.className = 'live-role-card';

  const hBadge = document.createElement('span');
  hBadge.className = 'badge badge-success';
  hBadge.style.alignSelf = 'flex-start';
  hBadge.textContent = 'For Instructor (Projector)';

  const hH2 = document.createElement('h2');
  hH2.textContent = 'Launch a Class Review Session';

  const fbStatus = document.createElement('div');
  fbStatus.className = `feedback-box ${hasFirebase ? 'is-correct' : 'is-close'}`;
  fbStatus.style.fontSize = '0.84rem';
  fbStatus.innerHTML = '';
  const fbStrong = document.createElement('strong');
  fbStrong.textContent = hasFirebase
    ? `Firebase connected (${course.firebase.projectId})`
    : 'Firebase not configured yet (Local Demo Mode available)';
  const fbSub = document.createElement('span');
  fbSub.textContent = hasFirebase
    ? 'Students can scan the QR code from any phone or laptop on campus Wi-Fi.'
    : 'Try Local Demo Mode now to preview Presenter + Phone tabs side-by-side, or add your free Firebase config in Instructor Studio → Course Settings.';
  fbStatus.append(fbStrong, fbSub);

  // Quiz checklist
  const quizField = document.createElement('div');
  quizField.className = 'field';
  const qLbl = document.createElement('label');
  qLbl.textContent = 'Select Quizzes to Include';
  const qList = document.createElement('div');
  qList.style.display = 'flex';
  qList.style.flexDirection = 'column';
  qList.style.gap = '6px';
  qList.style.maxHeight = '180px';
  qList.style.overflowY = 'auto';

  let firstChecked = false;
  for (const ch of course.chapters) {
    for (const qm of ch.quizzes) {
      const q = quizCache.get(qm.id);
      if (!q || !q.items.length) continue;
      const row = document.createElement('label');
      row.className = 'checkbox-row';
      row.style.padding = '6px 10px';
      row.style.borderRadius = '8px';
      row.style.background = 'var(--bg-page)';
      row.style.border = '1px solid var(--border)';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.value = qm.id;
      if (!firstChecked) {
        cb.checked = true;
        firstChecked = true;
      }
      const txt = document.createElement('span');
      txt.textContent = `Ch ${ch.number}: ${q.title} (${q.items.length} items)`;
      row.append(cb, txt);
      qList.appendChild(row);
    }
  }
  quizField.append(qLbl, qList);

  // Presenter options
  const optsGrid = document.createElement('div');
  optsGrid.style.display = 'grid';
  optsGrid.style.gridTemplateColumns = 'repeat(auto-fit, minmax(170px, 1fr))';
  optsGrid.style.gap = '10px';

  const figModeField = document.createElement('div');
  figModeField.className = 'field';
  const fmLbl = document.createElement('label');
  fmLbl.textContent = 'Figure Poll Mode';
  const fmSel = document.createElement('select');
  fmSel.className = 'select';
  fmSel.innerHTML = `
    <option value="figure-mcq">Figure Multiple Choice</option>
    <option value="figure-pin">Tap-the-Structure (Pin Heatmap)</option>
    <option value="figure-recall">Figure Recall (Type-in)</option>
  `;
  figModeField.append(fmLbl, fmSel);

  const maxLblField = document.createElement('div');
  maxLblField.className = 'field';
  const mlLbl = document.createElement('label');
  mlLbl.textContent = 'Labels per Figure';
  const mlSel = document.createElement('select');
  mlSel.className = 'select';
  mlSel.innerHTML = `
    <option value="4">Up to 4 labels</option>
    <option value="6" selected>Up to 6 labels</option>
    <option value="99">All labels</option>
  `;
  maxLblField.append(mlLbl, mlSel);

  optsGrid.append(figModeField, maxLblField);

  const shuffleRow = document.createElement('label');
  shuffleRow.className = 'checkbox-row';
  const shCb = document.createElement('input');
  shCb.type = 'checkbox';
  shCb.checked = false;
  const shTxt = document.createElement('span');
  shTxt.textContent = 'Shuffle slide order across selected items';
  shuffleRow.append(shCb, shTxt);

  const btnRow = document.createElement('div');
  btnRow.style.display = 'flex';
  btnRow.style.gap = '10px';
  btnRow.style.flexWrap = 'wrap';

  function gatherDeck() {
    const selectedIds = Array.from(qList.querySelectorAll('input[type="checkbox"]:checked')).map((c) => c.value);
    if (!selectedIds.length) {
      showToast('Select at least one quiz.', 'error');
      return null;
    }
    const items = [];
    const titles = [];
    for (const qId of selectedIds) {
      const q = quizCache.get(qId);
      if (q) {
        items.push(...q.items);
        titles.push(q.title);
      }
    }
    const deck = buildLiveDeck(items, {
      figureStyle: fmSel.value,
      shuffleSlides: shCb.checked,
      maxLabelsPerFigure: Number(mlSel.value) || 6,
    });
    if (!deck.length) {
      showToast('Selected quizzes have no pollable items.', 'error');
      return null;
    }
    return {
      title: titles.length === 1 ? titles[0] : `${titles.length} Quizzes Review`,
      deck,
    };
  }

  if (hasFirebase) {
    const launchLiveBtn = document.createElement('button');
    launchLiveBtn.type = 'button';
    launchLiveBtn.className = 'btn btn-primary btn-lg';
    launchLiveBtn.textContent = 'Start Live Session (Firebase) →';
    launchLiveBtn.addEventListener('click', () => {
      const picked = gatherDeck();
      if (picked) startPresenterSession(picked, false);
    });
    btnRow.appendChild(launchLiveBtn);
  }

  const launchDemoBtn = document.createElement('button');
  launchDemoBtn.type = 'button';
  launchDemoBtn.className = hasFirebase ? 'btn btn-sm' : 'btn btn-primary btn-lg';
  launchDemoBtn.textContent = hasFirebase ? 'Try Local Demo Mode' : 'Preview in Local Demo Mode →';
  launchDemoBtn.addEventListener('click', () => {
    const picked = gatherDeck();
    if (picked) startPresenterSession(picked, true);
  });
  btnRow.appendChild(launchDemoBtn);

  hostCard.append(hBadge, hH2, fbStatus, quizField, optsGrid, shuffleRow, btnRow);
  grid.append(joinCard, hostCard);
  root.appendChild(grid);
}

/* ---------------- Instructor Presenter View ---------------- */

async function startPresenterSession({ title, deck }, useDemo) {
  root.innerHTML = '<div class="card card-padded">Starting live classroom session…</div>';

  let client;
  try {
    client = useDemo ? createDemoLiveClient() : await createFirestoreLiveClient(course.firebase);
  } catch (err) {
    showToast(err.message, 'error');
    renderLanding();
    return;
  }

  const roomCode = generateRoomCode(4);
  const joinUrl = buildJoinUrl(roomCode, useDemo);

  const pState = {
    stepIndex: 0,
    revealed: false,
    acceptingResponses: true,
    showQr: true,
    responses: [],
    revealedResult: null,
    unsubResponses: null,
    keyHandler: null,
  };

  async function publishCurrentSlide(isInitial = false) {
    const slide = deck[pState.stepIndex];
    pState.revealed = false;
    pState.acceptingResponses = true;
    pState.revealedResult = null;
    pState.responses = [];

    if (pState.unsubResponses) {
      pState.unsubResponses();
      pState.unsubResponses = null;
    }

    const payload = {
      courseId: String(course.id || 'course').slice(0, 120),
      quizTitle: String(title || 'Live Review').slice(0, 200),
      stepIndex: pState.stepIndex,
      totalSteps: deck.length,
      stepId: slide.stepId,
      revealed: false,
      acceptingResponses: true,
      currentPrompt: slide.publicPrompt,
      revealedResult: null,
    };

    try {
      if (isInitial) {
        await client.createSession(roomCode, payload);
      } else {
        await client.updateSession(roomCode, payload);
      }
    } catch (err) {
      showToast(`Session sync error: ${err.message}`, 'error');
      return;
    }

    pState.unsubResponses = client.subscribeStepResponses(
      roomCode,
      slide.stepId,
      (list) => {
        pState.responses = list;
        const counterEl = document.getElementById('live-response-count');
        if (counterEl) {
          counterEl.textContent = `${list.length} response${list.length === 1 ? '' : 's'}`;
        }
        if (pState.revealed) {
          // Keep chart updated if a late response arrived right as Reveal fired
          pState.revealedResult = aggregateSlideResponses(slide, list);
          renderPresenter();
        }
      },
      (err) => showToast(`Listener error: ${err.message}`, 'error')
    );

    renderPresenter();
  }

  async function revealCurrentSlide() {
    const slide = deck[pState.stepIndex];
    const result = aggregateSlideResponses(slide, pState.responses);
    pState.revealed = true;
    pState.acceptingResponses = false;
    pState.revealedResult = result;

    try {
      await client.updateSession(roomCode, {
        revealed: true,
        acceptingResponses: false,
        revealedResult: result,
      });
    } catch (err) {
      showToast(`Reveal error: ${err.message}`, 'error');
    }
    renderPresenter();
  }

  async function toggleLockVoting() {
    if (pState.revealed) return;
    pState.acceptingResponses = !pState.acceptingResponses;
    await client.updateSession(roomCode, { acceptingResponses: pState.acceptingResponses });
    renderPresenter();
  }

  async function endSession() {
    if (!confirm('End this live classroom session?')) return;
    cleanup();
    try {
      await client.closeSession(roomCode);
    } catch {}
    showToast('Live session ended.', 'info');
    renderLanding();
  }

  function cleanup() {
    if (pState.unsubResponses) pState.unsubResponses();
    if (pState.keyHandler) window.removeEventListener('keydown', pState.keyHandler);
  }

  function renderPresenter() {
    root.innerHTML = '';
    const slide = deck[pState.stepIndex];
    const prompt = slide.publicPrompt;

    // Top projector control bar
    const topBar = document.createElement('div');
    topBar.className = 'presenter-topbar';

    const leftInfo = document.createElement('div');
    leftInfo.style.display = 'flex';
    leftInfo.style.alignItems = 'center';
    leftInfo.style.gap = '12px';
    leftInfo.style.flexWrap = 'wrap';

    const roomBadge = document.createElement('div');
    roomBadge.className = 'room-badge-lg';
    roomBadge.innerHTML = `<span>Room</span><span class="room-code-display">${roomCode}</span>`;

    const slideBadge = document.createElement('span');
    slideBadge.className = 'badge tabular';
    slideBadge.textContent = `Slide ${pState.stepIndex + 1} / ${deck.length}`;

    const respPill = document.createElement('div');
    respPill.className = 'response-counter-pill tabular';
    const dot = document.createElement('span');
    dot.className = 'pulse-dot';
    const countSpan = document.createElement('span');
    countSpan.id = 'live-response-count';
    countSpan.textContent = `${pState.responses.length} response${pState.responses.length === 1 ? '' : 's'}`;
    respPill.append(dot, countSpan);

    leftInfo.append(roomBadge, slideBadge, respPill);
    if (useDemo) {
      const demoTag = document.createElement('span');
      demoTag.className = 'badge badge-warn';
      demoTag.textContent = 'Local Demo Mode';
      leftInfo.appendChild(demoTag);
    }

    const controls = document.createElement('div');
    controls.style.display = 'flex';
    controls.style.gap = '8px';
    controls.style.flexWrap = 'wrap';

    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'btn btn-sm';
    prevBtn.textContent = '← Prev';
    prevBtn.disabled = pState.stepIndex === 0;
    prevBtn.addEventListener('click', () => {
      pState.stepIndex -= 1;
      publishCurrentSlide(false);
    });

    const lockBtn = document.createElement('button');
    lockBtn.type = 'button';
    lockBtn.className = 'btn btn-sm';
    lockBtn.disabled = pState.revealed;
    lockBtn.textContent = pState.acceptingResponses ? 'Lock Voting' : 'Unlock Voting';
    lockBtn.addEventListener('click', toggleLockVoting);

    const revealBtn = document.createElement('button');
    revealBtn.type = 'button';
    revealBtn.className = pState.revealed ? 'btn btn-success btn-sm' : 'btn btn-primary btn-sm';
    revealBtn.disabled = pState.revealed;
    revealBtn.textContent = pState.revealed ? '✓ Revealed' : 'Reveal Answer & Results';
    revealBtn.addEventListener('click', revealCurrentSlide);

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = pState.revealed ? 'btn btn-primary btn-sm' : 'btn btn-sm';
    nextBtn.textContent = pState.stepIndex + 1 < deck.length ? 'Next →' : 'Last Slide';
    nextBtn.disabled = pState.stepIndex + 1 >= deck.length;
    nextBtn.addEventListener('click', () => {
      pState.stepIndex += 1;
      publishCurrentSlide(false);
    });

    const qrToggleBtn = document.createElement('button');
    qrToggleBtn.type = 'button';
    qrToggleBtn.className = pState.showQr ? 'btn btn-sm' : 'btn btn-soft btn-sm';
    qrToggleBtn.textContent = pState.showQr ? 'Hide QR' : 'Show QR';
    qrToggleBtn.title = 'Toggle QR code sidebar (shortcut: Q)';
    qrToggleBtn.addEventListener('click', () => {
      pState.showQr = !pState.showQr;
      renderPresenter();
    });

    const endBtn = document.createElement('button');
    endBtn.type = 'button';
    endBtn.className = 'btn btn-danger btn-sm';
    endBtn.textContent = 'End';
    endBtn.addEventListener('click', endSession);

    controls.append(prevBtn, lockBtn, revealBtn, nextBtn, qrToggleBtn, endBtn);
    topBar.append(leftInfo, controls);
    root.appendChild(topBar);

    // Main Projector Grid
    const grid = document.createElement('div');
    grid.className = `presenter-grid${pState.showQr ? '' : ' is-fullwidth'}`;

    // Left: Active Question / Figure Stage
    const stageCard = document.createElement('div');
    stageCard.className = 'presenter-stage-card';

    const titleTag = document.createElement('span');
    titleTag.className = 'badge badge-accent';
    titleTag.style.alignSelf = 'flex-start';
    titleTag.textContent = prompt.title;

    const promptH = document.createElement('div');
    promptH.className = 'presenter-prompt';
    promptH.textContent = prompt.prompt;

    stageCard.append(titleTag, promptH);

    if (prompt.image) {
      stageCard.appendChild(
        renderLiveFigure(prompt, {
          revealedResult: pState.revealed ? pState.revealedResult : null,
          interactivePin: false,
        })
      );
    }

    // Before reveal: show MCQ options cleanly on projector
    if (!pState.revealed && prompt.options?.length) {
      const optGrid = document.createElement('div');
      optGrid.className = 'live-mcq-options';
      for (const opt of prompt.options) {
        const row = document.createElement('div');
        row.className = 'live-mcq-row';
        const key = document.createElement('span');
        key.className = 'live-mcq-key';
        key.textContent = opt.id;
        const txt = document.createElement('span');
        txt.textContent = opt.text;
        row.append(key, txt);
        optGrid.appendChild(row);
      }
      stageCard.appendChild(optGrid);
    }

    if (pState.revealed && pState.revealedResult) {
      stageCard.appendChild(renderDistributionPanel(pState.revealedResult));
    }

    grid.appendChild(stageCard);

    // Right: QR Code & Quick Info
    if (pState.showQr) {
      const side = document.createElement('div');
      side.className = 'presenter-side';

      const qrCard = document.createElement('div');
      qrCard.className = 'qr-card';

      const qrHead = document.createElement('div');
      qrHead.style.width = '100%';
      qrHead.style.display = 'flex';
      qrHead.style.alignItems = 'center';
      qrHead.style.justifyContent = 'space-between';
      qrHead.style.gap = '8px';

      const qrTitle = document.createElement('strong');
      qrTitle.textContent = 'Scan to Vote (Anonymous)';

      const hideQrInline = document.createElement('button');
      hideQrInline.type = 'button';
      hideQrInline.className = 'btn btn-ghost btn-sm';
      hideQrInline.style.minHeight = '28px';
      hideQrInline.style.padding = '2px 8px';
      hideQrInline.textContent = 'Hide';
      hideQrInline.title = 'Hide QR code to maximize figure space (Room code stays in top bar)';
      hideQrInline.addEventListener('click', () => {
        pState.showQr = false;
        renderPresenter();
      });

      qrHead.append(qrTitle, hideQrInline);

      const qrFrame = document.createElement('div');
      qrFrame.className = 'qr-frame';
      qrFrame.appendChild(createQrSvgElement(joinUrl, { sizePx: 200 }));

      const codeText = document.createElement('div');
      codeText.innerHTML = `<span style="font-size:0.85rem;color:var(--ink-muted);">Room Code:</span> <span class="room-code-display">${roomCode}</span>`;

      const urlText = document.createElement('div');
      urlText.className = 'qr-url-text';
      urlText.textContent = joinUrl;

      qrCard.append(qrHead, qrFrame, codeText, urlText);

      if (useDemo) {
        const simBtn = document.createElement('a');
        simBtn.href = joinUrl;
        simBtn.target = '_blank';
        simBtn.rel = 'noopener noreferrer';
        simBtn.className = 'btn btn-soft btn-sm';
        simBtn.textContent = 'Open Simulated Student Tab ↗';
        qrCard.appendChild(simBtn);
      }

      const keyHint = document.createElement('p');
      keyHint.style.fontSize = '0.78rem';
      keyHint.style.color = 'var(--ink-muted)';
      keyHint.textContent = 'Shortcuts: R = Reveal • Q = Toggle QR • ← / → = Change Slide';
      qrCard.appendChild(keyHint);

      side.appendChild(qrCard);
      grid.appendChild(side);
    }

    root.appendChild(grid);
  }

  pState.keyHandler = (e) => {
    if (e.target.closest('input, textarea, select')) return;
    if ((e.key === 'r' || e.key === 'R') && !pState.revealed) {
      revealCurrentSlide();
    } else if (e.key === 'q' || e.key === 'Q') {
      pState.showQr = !pState.showQr;
      renderPresenter();
    } else if (e.key === 'ArrowRight' && pState.stepIndex + 1 < deck.length) {
      pState.stepIndex += 1;
      publishCurrentSlide(false);
    } else if (e.key === 'ArrowLeft' && pState.stepIndex > 0) {
      pState.stepIndex -= 1;
      publishCurrentSlide(false);
    }
  };
  window.addEventListener('keydown', pState.keyHandler);

  await publishCurrentSlide(true);
}

/* ---------------- Student Phone Join View ---------------- */

async function startStudentJoin(roomCode, useDemo) {
  root.innerHTML = `<div class="join-shell"><div class="card card-padded">Connecting to room <strong>${roomCode}</strong>…</div></div>`;

  let client;
  try {
    client = useDemo ? createDemoLiveClient() : await createFirestoreLiveClient(course.firebase);
  } catch (err) {
    showToast(err.message, 'error');
    renderLanding();
    return;
  }

  const jState = {
    session: null,
    lastStepId: null,
    myOptionId: null,
    myText: '',
    myPin: null,
    submitted: false,
    submitting: false,
    syncing: false,
    unsub: null,
    reconnectTimer: null,
  };

  function applySessionUpdate(data) {
    const stepChanged = Boolean(data && data.stepId !== jState.lastStepId);
    if (stepChanged) {
      jState.lastStepId = data.stepId;
      jState.myOptionId = null;
      jState.myText = '';
      jState.myPin = null;
      jState.submitted = false;
    }
    jState.session = data;
    renderStudentJoin();
    if (stepChanged) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  function attachListener() {
    if (jState.unsub) {
      jState.unsub();
      jState.unsub = null;
    }
    jState.unsub = client.subscribeSession(
      roomCode,
      (data) => applySessionUpdate(data),
      () => {
        // Silently re-establish listener if mobile Safari/Wi-Fi drops the channel
        if (jState.reconnectTimer) clearTimeout(jState.reconnectTimer);
        jState.reconnectTimer = setTimeout(() => {
          attachListener();
          refreshFromServer(false);
        }, 2000);
      }
    );
  }

  async function refreshFromServer(showFeedback = false) {
    if (!client.getSessionOnce || jState.syncing) return;
    jState.syncing = true;
    try {
      const fresh = await client.getSessionOnce(roomCode);
      applySessionUpdate(fresh);
      if (showFeedback) showToast('Synced to latest slide.', 'success');
    } catch {
      if (showFeedback) showToast('Could not reach server. Check Wi-Fi.', 'error');
    } finally {
      jState.syncing = false;
    }
  }

  const onWake = () => {
    if (document.visibilityState === 'visible') {
      attachListener();
      refreshFromServer(false);
    }
  };
  const onOnline = () => {
    attachListener();
    refreshFromServer(false);
  };
  document.addEventListener('visibilitychange', onWake);
  window.addEventListener('pageshow', onOnline);
  window.addEventListener('online', onOnline);

  function cleanupJoin() {
    if (jState.unsub) jState.unsub();
    if (jState.reconnectTimer) clearTimeout(jState.reconnectTimer);
    document.removeEventListener('visibilitychange', onWake);
    window.removeEventListener('pageshow', onOnline);
    window.removeEventListener('online', onOnline);
  }

  attachListener();

  async function sendVote(payload) {
    if (!jState.session || jState.session.status !== 'open' || !jState.session.acceptingResponses || jState.session.revealed) {
      return;
    }
    jState.submitting = true;
    renderStudentJoin();
    try {
      await client.submitResponse(roomCode, jState.session.stepId, payload);
      jState.submitted = true;
    } catch (err) {
      showToast(`Could not submit response: ${err.message}`, 'error');
    } finally {
      jState.submitting = false;
      renderStudentJoin();
    }
  }

  function renderStudentJoin() {
    root.innerHTML = '';
    const shell = document.createElement('div');
    shell.className = 'join-shell';

    const s = jState.session;
    if (!s) {
      const card = document.createElement('div');
      card.className = 'card card-padded';
      card.style.textAlign = 'center';
      const h = document.createElement('h2');
      h.textContent = `Room ${roomCode} not found`;
      const p = document.createElement('p');
      p.style.marginTop = '8px';
      p.style.color = 'var(--ink-muted)';
      p.textContent = 'Check the 4-character room code on the projector and try again.';
      const back = document.createElement('button');
      back.type = 'button';
      back.className = 'btn btn-primary';
      back.style.marginTop = '14px';
      back.textContent = 'Enter Another Code';
      back.addEventListener('click', () => {
        cleanupJoin();
        renderLanding();
      });
      card.append(h, p, back);
      shell.appendChild(card);
      root.appendChild(shell);
      return;
    }

    // Status bar
    const statusBar = document.createElement('div');
    statusBar.className = 'join-status-bar';
    const leftS = document.createElement('span');
    leftS.textContent = `Room ${s.roomCode} • ${s.quizTitle || 'Live Review'}`;

    const rightWrap = document.createElement('div');
    rightWrap.style.display = 'flex';
    rightWrap.style.alignItems = 'center';
    rightWrap.style.gap = '6px';

    const rightS = document.createElement('span');
    rightS.className = 'badge badge-accent tabular';
    rightS.textContent = s.status === 'closed' ? 'Session Ended' : `Q ${(s.stepIndex ?? 0) + 1} / ${s.totalSteps || 1}`;

    const syncBtn = document.createElement('button');
    syncBtn.type = 'button';
    syncBtn.className = 'btn btn-ghost btn-sm';
    syncBtn.style.minHeight = '28px';
    syncBtn.style.padding = '2px 7px';
    syncBtn.title = 'Refresh current slide';
    syncBtn.setAttribute('aria-label', 'Refresh current slide');
    syncBtn.textContent = '↻';
    syncBtn.addEventListener('click', () => refreshFromServer(true));

    rightWrap.append(rightS, syncBtn);
    statusBar.append(leftS, rightWrap);
    shell.appendChild(statusBar);

    if (s.status === 'closed' || !s.currentPrompt) {
      const doneCard = document.createElement('div');
      doneCard.className = 'card card-padded';
      doneCard.style.textAlign = 'center';
      const h = document.createElement('h2');
      h.textContent = 'Class Review Complete!';
      const p = document.createElement('p');
      p.style.marginTop = '8px';
      p.style.color = 'var(--ink-muted)';
      p.textContent = 'Want to keep practicing on your own? Head to the Self-Test Home page.';
      const a = document.createElement('a');
      a.href = 'index.html';
      a.className = 'btn btn-primary';
      a.style.marginTop = '14px';
      a.textContent = 'Open Self-Tests →';
      doneCard.append(h, p, a);
      shell.appendChild(doneCard);
      root.appendChild(shell);
      return;
    }

    const prompt = s.currentPrompt;
    const locked = !s.acceptingResponses || s.revealed;

    const card = document.createElement('div');
    card.className = 'card card-padded';
    card.style.display = 'flex';
    card.style.flexDirection = 'column';
    card.style.gap = '14px';

    const promptEl = document.createElement('h2');
    promptEl.style.fontSize = '1.15rem';
    promptEl.textContent = prompt.prompt;
    card.appendChild(promptEl);

    if (prompt.image) {
      card.appendChild(
        renderLiveFigure(prompt, {
          revealedResult: s.revealed ? s.revealedResult : null,
          interactivePin: prompt.kind === 'figure-pin' && !locked,
          myPin: jState.myPin,
          onPickPin: (pt) => {
            jState.myPin = pt;
            sendVote({ kind: 'pin', pin: pt });
          },
        })
      );
    }

    // Input controls by question kind
    if (prompt.kind === 'mcq' || prompt.kind === 'figure-mcq') {
      const optList = document.createElement('div');
      optList.className = 'live-mcq-options';

      for (const opt of prompt.options || []) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'join-option-btn';
        btn.disabled = locked || jState.submitting;

        if (s.revealed && s.revealedResult) {
          if (opt.id === s.revealedResult.correctOptionId) btn.classList.add('is-correct');
          else if (jState.myOptionId === opt.id) btn.classList.add('is-wrong');
        } else if (jState.myOptionId === opt.id) {
          btn.className = 'join-option-btn is-picked';
        }

        const key = document.createElement('span');
        key.className = 'live-mcq-key';
        key.textContent = opt.id;

        const txt = document.createElement('span');
        txt.textContent = opt.text;

        btn.append(key, txt);
        btn.addEventListener('click', () => {
          jState.myOptionId = opt.id;
          sendVote({ kind: 'option', optionId: opt.id });
        });
        optList.appendChild(btn);
      }
      card.appendChild(optList);
    } else if (prompt.kind === 'recall') {
      const form = document.createElement('form');
      form.style.display = 'flex';
      form.style.gap = '8px';
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'input';
      input.placeholder = 'Type your answer...';
      input.value = jState.myText;
      input.disabled = locked || jState.submitting;
      input.addEventListener('input', () => {
        jState.myText = input.value;
      });
      const subBtn = document.createElement('button');
      subBtn.type = 'submit';
      subBtn.className = 'btn btn-primary';
      subBtn.textContent = jState.submitted ? 'Update' : 'Submit';
      subBtn.disabled = locked || jState.submitting;
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const cleaned = input.value.trim().slice(0, 200);
        if (!cleaned) return;
        jState.myText = cleaned;
        sendVote({ kind: 'text', text: cleaned });
      });
      form.append(input, subBtn);
      card.appendChild(form);
    } else if (prompt.kind === 'figure-pin' && !locked) {
      const tip = document.createElement('p');
      tip.style.fontSize = '0.86rem';
      tip.style.color = 'var(--ink-muted)';
      tip.textContent = jState.myPin
        ? 'Pin placed! Tap anywhere else on the figure to move your pin before the instructor reveals.'
        : 'Tap directly on the figure above to place your pin.';
      card.appendChild(tip);
    }

    if (jState.submitted && !s.revealed) {
      const ok = document.createElement('div');
      ok.className = 'feedback-box is-correct';
      ok.innerHTML = '<strong>Response received ✓</strong><span style="font-size:0.84rem;">Waiting for instructor to reveal results…</span>';
      card.appendChild(ok);
    } else if (!s.acceptingResponses && !s.revealed) {
      const lk = document.createElement('div');
      lk.className = 'feedback-box is-close';
      lk.innerHTML = '<strong>Voting is locked</strong><span style="font-size:0.84rem;">Waiting for instructor to reveal results…</span>';
      card.appendChild(lk);
    }

    if (s.revealed && s.revealedResult) {
      card.appendChild(renderDistributionPanel(s.revealedResult));
    }

    shell.appendChild(card);
    root.appendChild(shell);
  }
}

/* ---------------- Shared Render Helpers (Figure + Distribution Chart) ---------------- */

function renderLiveFigure(prompt, { revealedResult = null, interactivePin = false, myPin = null, onPickPin = null }) {
  const wrap = document.createElement('div');
  wrap.style.background = '#ffffff';
  wrap.style.border = '1px solid var(--border)';
  wrap.style.borderRadius = 'var(--radius-md)';
  wrap.style.padding = '8px';
  wrap.style.display = 'flex';
  wrap.style.justifyContent = 'center';

  const stage = document.createElement('div');
  stage.className = 'tappable-figure-stage';
  if (!interactivePin) stage.style.cursor = 'default';

  const img = document.createElement('img');
  img.src = prompt.image;
  img.alt = prompt.title || 'Figure';
  img.draggable = false;

  const overlay = document.createElement('div');
  overlay.className = 'figure-overlay';

  // Cover masks (hidden non-quiz areas)
  for (const cov of prompt.covers || []) {
    const covEl = document.createElement('div');
    covEl.className = 'figure-cover';
    covEl.style.left = `${cov.box.x * 100}%`;
    covEl.style.top = `${cov.box.y * 100}%`;
    covEl.style.width = `${cov.box.w * 100}%`;
    covEl.style.height = `${cov.box.h * 100}%`;
    covEl.style.backgroundColor = cov.fill || '#ffffff';
    overlay.appendChild(covEl);
  }

  // Occlusion masks
  const targetPinIds = new Set(revealedResult?.targetLabelIds || []);
  for (const m of prompt.masks || []) {
    const boxEl = document.createElement('div');
    boxEl.className = 'label-mask';
    boxEl.style.cursor = interactivePin ? 'crosshair' : 'default';
    boxEl.style.left = `${m.box.x * 100}%`;
    boxEl.style.top = `${m.box.y * 100}%`;
    boxEl.style.width = `${m.box.w * 100}%`;
    boxEl.style.height = `${m.box.h * 100}%`;

    const tag = document.createElement('span');
    tag.className = 'mask-tag';

    const isActive = m.id === prompt.activeMaskId;
    const isPinTargetRevealed = revealedResult && targetPinIds.has(m.id);

    if ((isActive && revealedResult) || isPinTargetRevealed) {
      boxEl.classList.add('is-solved');
      tag.textContent = revealedResult.correctText;
    } else if (isActive) {
      boxEl.classList.add('is-active');
      tag.textContent = '?';
    } else {
      tag.textContent = '•••';
    }

    boxEl.appendChild(tag);
    overlay.appendChild(boxEl);
  }

  // Revealed class Pin Heatmap dots
  if (revealedResult?.pins?.length) {
    for (const pt of revealedResult.pins) {
      const dot = document.createElement('div');
      dot.className = `live-pin-dot ${pt.correct ? 'is-correct' : 'is-wrong'}`;
      dot.style.left = `${pt.x * 100}%`;
      dot.style.top = `${pt.y * 100}%`;
      overlay.appendChild(dot);
    }
  }

  // Student's own pin
  if (myPin) {
    const mine = document.createElement('div');
    mine.className = 'live-pin-dot is-mine';
    mine.style.left = `${myPin.x * 100}%`;
    mine.style.top = `${myPin.y * 100}%`;
    overlay.appendChild(mine);
  }

  if (interactivePin && onPickPin) {
    stage.addEventListener('click', (e) => {
      const rect = stage.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
      onPickPin({ x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000 });
    });
  }

  stage.append(img, overlay);
  wrap.appendChild(stage);
  return wrap;
}

function renderDistributionPanel(result) {
  const box = document.createElement('div');
  box.style.display = 'flex';
  box.style.flexDirection = 'column';
  box.style.gap = '12px';

  const banner = document.createElement('div');
  banner.className = 'feedback-box is-correct';
  const strong = document.createElement('strong');
  strong.textContent = `Answer: ${result.correctText}  (${result.correctPercent}% correct • ${result.totalResponses} response${result.totalResponses === 1 ? '' : 's'})`;
  banner.appendChild(strong);
  if (result.explanation) {
    const exp = document.createElement('span');
    exp.style.fontSize = '0.88rem';
    exp.textContent = result.explanation;
    banner.appendChild(exp);
  }
  box.appendChild(banner);

  if (result.distribution?.length) {
    const chart = document.createElement('div');
    chart.className = 'dist-chart';

    for (const row of result.distribution) {
      const rowEl = document.createElement('div');
      rowEl.className = `dist-row${row.isCorrect ? ' is-correct' : ''}`;

      const head = document.createElement('div');
      head.className = 'dist-row-head';
      const lbl = document.createElement('span');
      lbl.textContent = row.isCorrect ? `✓ ${row.label}` : row.label;
      const stat = document.createElement('span');
      stat.className = 'tabular';
      stat.textContent = `${row.percent}% (${row.count})`;
      head.append(lbl, stat);

      const track = document.createElement('div');
      track.className = 'dist-bar-track';
      const fill = document.createElement('div');
      fill.className = 'dist-bar-fill';
      fill.style.width = `${row.percent}%`;
      track.appendChild(fill);

      rowEl.append(head, track);
      chart.appendChild(rowEl);
    }

    box.appendChild(chart);
  }

  return box;
}

/* ---------------- Bootstrap ---------------- */

async function init() {
  try {
    await loadCourseAndQuizzes();
  } catch (err) {
    root.innerHTML = `<div class="card card-padded"><h2>Could not load course</h2><p style="margin-top:8px;">${err.message}</p></div>`;
    return;
  }

  const params = new URLSearchParams(window.location.search);
  const room = (params.get('room') || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const isDemo = params.get('demo') === '1' || !course.firebase;

  if (room.length >= 4) {
    startStudentJoin(room, isDemo);
  } else {
    renderLanding();
  }
}

init();
