/**
 * Firebase Cloud Firestore + Anonymous Auth client for Live Class Review (live.html).
 * Loaded dynamically from the official Firebase Web CDN (zero build step!).
 *
 * Also includes a zero-config Local Demo transport (via BroadcastChannel) so the
 * instructor can test Presenter + Student Phone tabs locally even before creating
 * their Firebase project.
 */

const FIREBASE_SDK_VERSION = '11.6.1';

let cachedSdk = null;
let cachedFirebase = null;
let cachedConfigKey = '';

async function loadFirebaseSdk() {
  if (cachedSdk) return cachedSdk;
  const base = `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}`;
  const [appMod, authMod, fsMod] = await Promise.all([
    import(`${base}/firebase-app.js`),
    import(`${base}/firebase-auth.js`),
    import(`${base}/firebase-firestore.js`),
  ]);
  cachedSdk = { appMod, authMod, fsMod };
  return cachedSdk;
}

export function generateRoomCode(len = 4) {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // omits 0/O/1/I/L for readability on projectors
  let out = '';
  for (let i = 0; i < len; i++) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return out;
}

/**
 * Connects to Firebase with invisible Anonymous Auth so every device gets an
 * anonymous UID (no login screen, no personal data) enforcing 1 vote per device
 * and host-only slide control via firestore.rules.
 */
export async function createFirestoreLiveClient(firebaseConfig) {
  if (!firebaseConfig?.apiKey || !firebaseConfig?.projectId || !firebaseConfig?.appId) {
    throw new Error('Firebase is not configured yet for this course. Add your Firebase Web Config in Instructor Studio → Course & Chapter Settings.');
  }

  const { appMod, authMod, fsMod } = await loadFirebaseSdk();
  const key = `${firebaseConfig.projectId}:${firebaseConfig.appId}`;

  if (!cachedFirebase || cachedConfigKey !== key) {
    const appName = `live-${firebaseConfig.projectId}`;
    const existing = appMod.getApps().find((a) => a.name === appName);
    const app = existing || appMod.initializeApp(firebaseConfig, appName);
    const auth = authMod.getAuth(app);
    // Force classic XHR long-polling so iOS Safari and strict campus Wi-Fi proxies
    // never silently stall Firestore's HTTP/2 or Fetch streaming channel.
    let db;
    try {
      db = fsMod.initializeFirestore(app, {
        experimentalForceLongPolling: true,
        useFetchStreams: false,
      });
    } catch {
      db = fsMod.getFirestore(app);
    }
    cachedFirebase = { app, auth, db };
    cachedConfigKey = key;
  }

  const { auth, db } = cachedFirebase;
  if (!auth.currentUser) {
    try {
      await authMod.signInAnonymously(auth);
    } catch (err) {
      if (err?.code === 'auth/operation-not-allowed' || err?.code === 'auth/admin-restricted-operation') {
        throw new Error('Enable "Anonymous" sign-in under Firebase Console → Authentication → Sign-in method.');
      }
      throw new Error(`Firebase sign-in failed: ${err.message}`);
    }
  }

  const uid = auth.currentUser.uid;

  return {
    mode: 'firebase',
    uid,

    async createSession(roomCode, payload) {
      const ref = fsMod.doc(db, 'liveSessions', roomCode);
      await fsMod.setDoc(ref, {
        ...payload,
        roomCode,
        hostUid: uid,
        status: 'open',
        createdAt: fsMod.serverTimestamp(),
        updatedAt: fsMod.serverTimestamp(),
      });
    },

    async updateSession(roomCode, patch) {
      const ref = fsMod.doc(db, 'liveSessions', roomCode);
      await fsMod.updateDoc(ref, {
        ...patch,
        updatedAt: fsMod.serverTimestamp(),
      });
    },

    async closeSession(roomCode) {
      const ref = fsMod.doc(db, 'liveSessions', roomCode);
      await fsMod.updateDoc(ref, {
        status: 'closed',
        acceptingResponses: false,
        currentPrompt: null,
        updatedAt: fsMod.serverTimestamp(),
      });
    },

    async getSessionOnce(roomCode) {
      const ref = fsMod.doc(db, 'liveSessions', roomCode);
      const snap = fsMod.getDocFromServer
        ? await fsMod.getDocFromServer(ref).catch(() => fsMod.getDoc(ref))
        : await fsMod.getDoc(ref);
      return snap.exists() ? snap.data() : null;
    },

    subscribeSession(roomCode, onData, onError) {
      const ref = fsMod.doc(db, 'liveSessions', roomCode);
      return fsMod.onSnapshot(
        ref,
        (snap) => {
          onData(snap.exists() ? snap.data() : null);
        },
        (err) => {
          if (onError) onError(err);
        }
      );
    },

    subscribeStepResponses(roomCode, stepId, onResponses, onError) {
      const colRef = fsMod.collection(db, 'liveSessions', roomCode, 'steps', stepId, 'responses');
      return fsMod.onSnapshot(
        colRef,
        (snap) => {
          const list = [];
          snap.forEach((docSnap) => list.push(docSnap.data()));
          onResponses(list);
        },
        (err) => {
          if (onError) onError(err);
        }
      );
    },

    async submitResponse(roomCode, stepId, { kind, optionId = null, text = null, pin = null }) {
      const ref = fsMod.doc(db, 'liveSessions', roomCode, 'steps', stepId, 'responses', uid);
      await fsMod.setDoc(ref, {
        uid,
        kind,
        optionId,
        text,
        pin,
        updatedAt: fsMod.serverTimestamp(),
      });
    },
  };
}

/**
 * Local same-browser Demo Client (uses BroadcastChannel + sessionStorage)
 * so the instructor can immediately preview Presenter + Join in two browser tabs
 * before setting up Firebase.
 */
export function createDemoLiveClient() {
  const uid = `demo-${Math.random().toString(36).slice(2, 8)}`;
  const channel = new BroadcastChannel('selftest_live_demo_v1');
  const sessionListeners = new Map();
  const responseListeners = new Map();

  const sessionKey = (rc) => `selftest_demo_session:${rc}`;
  const respKey = (rc, sid) => `selftest_demo_resps:${rc}:${sid}`;

  function readJson(k, fallback) {
    try {
      const raw = localStorage.getItem(k);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function writeJson(k, val) {
    localStorage.setItem(k, JSON.stringify(val));
  }

  function notifySession(roomCode) {
    const data = readJson(sessionKey(roomCode), null);
    const fns = sessionListeners.get(roomCode);
    if (fns) fns.forEach((fn) => fn(data));
  }

  function notifyResponses(roomCode, stepId) {
    const map = readJson(respKey(roomCode, stepId), {});
    const list = Object.values(map);
    const fns = responseListeners.get(`${roomCode}:${stepId}`);
    if (fns) fns.forEach((fn) => fn(list));
  }

  channel.onmessage = (ev) => {
    const msg = ev.data || {};
    if (msg.type === 'session') notifySession(msg.roomCode);
    if (msg.type === 'response') notifyResponses(msg.roomCode, msg.stepId);
  };

  return {
    mode: 'demo',
    uid,

    async createSession(roomCode, payload) {
      writeJson(sessionKey(roomCode), { ...payload, roomCode, hostUid: uid, status: 'open' });
      notifySession(roomCode);
      channel.postMessage({ type: 'session', roomCode });
    },

    async updateSession(roomCode, patch) {
      const prev = readJson(sessionKey(roomCode), {});
      writeJson(sessionKey(roomCode), { ...prev, ...patch });
      notifySession(roomCode);
      channel.postMessage({ type: 'session', roomCode });
    },

    async closeSession(roomCode) {
      const prev = readJson(sessionKey(roomCode), {});
      writeJson(sessionKey(roomCode), { ...prev, status: 'closed', acceptingResponses: false, currentPrompt: null });
      notifySession(roomCode);
      channel.postMessage({ type: 'session', roomCode });
    },

    async getSessionOnce(roomCode) {
      return readJson(sessionKey(roomCode), null);
    },

    subscribeSession(roomCode, onData) {
      if (!sessionListeners.has(roomCode)) sessionListeners.set(roomCode, new Set());
      sessionListeners.get(roomCode).add(onData);
      onData(readJson(sessionKey(roomCode), null));
      return () => sessionListeners.get(roomCode)?.delete(onData);
    },

    subscribeStepResponses(roomCode, stepId, onResponses) {
      const key = `${roomCode}:${stepId}`;
      if (!responseListeners.has(key)) responseListeners.set(key, new Set());
      responseListeners.get(key).add(onResponses);
      onResponses(Object.values(readJson(respKey(roomCode, stepId), {})));
      return () => responseListeners.get(key)?.delete(onResponses);
    },

    async submitResponse(roomCode, stepId, { kind, optionId = null, text = null, pin = null }) {
      const key = respKey(roomCode, stepId);
      const map = readJson(key, {});
      map[uid] = { uid, kind, optionId, text, pin };
      writeJson(key, map);
      notifyResponses(roomCode, stepId);
      channel.postMessage({ type: 'response', roomCode, stepId });
    },
  };
}
