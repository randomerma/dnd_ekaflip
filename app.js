(function () {
  'use strict';

  const DATA = window.CHARACTER_DATA;
  const STORAGE_KEY = 'ecaflip_echo_knight_state_v1';
  const COUNTERS_CLOUD_KEY = 'ecaflip_counters_v2';
  const INVENTORY_CLOUD_KEY = 'ecaflip_inventory_v2';
  const NOTES_CLOUD_KEY = 'ecaflip_notes_v2';
  const BETS_CLOUD_KEY = 'ecaflip_bets_v2';
  const WAKELOCK_KEY = 'ecaflip_wakelock_v1';
  const GH_TOKEN_KEY = 'ecaflip_gh_token_v1';
  const GH_OWNER = 'randomerma';
  const GH_REPO = 'dnd_ekaflip';
  const GH_BRANCH = 'attachments';
  const MAX_GH_FILE_BYTES = 20 * 1024 * 1024;
  const TAB_ORDER = ['combat', 'abilities', 'notes', 'sheet'];
  const tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;

  function cloneDefaultInventory() {
    return (DATA.equipment || []).map((item) => (
      typeof item === 'string'
        ? { id: `eq_${Math.random().toString(36).slice(2, 7)}`, name: item, qty: 1, cat: 'Снаряжение' }
        : { ...item }
    ));
  }

  function createDefaultState() {
    return {
      updatedAt: 0,
      countersUpdatedAt: 0,
      inventoryUpdatedAt: 0,
      notesUpdatedAt: 0,
      betsUpdatedAt: 0,
      hp: DATA.basics.baseMaxHp,
      tempHp: 0,
      maxHpMod: 0,
      shieldEquipped: true,
      echoActive: false,
      inspiration: false,
      exhaustion: 0,
      deathSaves: { successes: 0, failures: 0 },
      hitDice: { d10: DATA.hitDice.d10.max, d8: DATA.hitDice.d8.max },
      resources: {
        secondWind: DATA.resources.secondWind.max,
        actionSurge: DATA.resources.actionSurge.max,
        trickPoints: DATA.resources.trickPoints.max,
        unleashIncarnation: DATA.resources.unleashIncarnation.max,
        neverTellOdds: DATA.resources.neverTellOdds.max,
        sprayOfCards: DATA.resources.sprayOfCards.max,
        oracleDivination: DATA.resources.oracleDivination.max,
      },
      oraclePortent: null,
      oraclePortentUsed: false,
      oracleRepeatCount: 0,
      lastOddsRoll: null,
      lastCoinFlip: null,
      conditions: [],
      customBuffs: [],
      inventory: cloneDefaultInventory(),
      notes: [],
      deletedNoteIds: [],
      bets: [],
      coins: { ...DATA.basics.startingCoins },
      log: [],
    };
  }

  let state = createDefaultState();
  let toastTimer = null;
  let cloudSaveTimer = null;
  let serverSaveTimer = null;
  let ghStateSaveTimer = null;
  let pendingCloudSave = false;
  let editingNoteId = null;
  let pendingFiles = [];
  let noteFilterTag = 'Все';
  let betFilterStatus = 'all';
  let activeNotesSubTab = 'notes';
  let cachedFilesMap = new Map();
  let activeObjectUrls = [];
  let ghToken = '';
  let ghStatusState = 'readonly'; // 'readonly' | 'ok' | 'busy' | 'err'
  let ghStatusLabel = 'Только чтение';
  let isSavingNote = false;
  let dndCatalog = null;
  let dndCatalogLoading = false;
  let catalogCatFilter = 'Все';
  let wildMagicTable = null;
  let wildMagicLoading = false;
  let wakeLockEnabled = false;
  let wakeLockSentinel = null;

  const $ = (id) => document.getElementById(id);

  function svgIcon(name, extraClass) {
    return `<svg class="ic ${extraClass || 'ic-sm'}" aria-hidden="true"><use href="#ic-${name}"></use></svg>`;
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} Б`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} КБ`;
    return `${(n / (1024 * 1024)).toFixed(2)} МБ`;
  }

  function formatDateTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const min = String(d.getMinutes()).padStart(2, '0');
    return `${dd}.${mm} ${hh}:${min}`;
  }

  function bytesToBase64(bytes) {
    const CHUNK = 0x8000;
    const parts = [];
    for (let i = 0; i < bytes.length; i += CHUNK) {
      parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK)));
    }
    return btoa(parts.join(''));
  }

  function utf8ToBase64(str) {
    return bytesToBase64(new TextEncoder().encode(str));
  }

  function base64ToUtf8(b64) {
    const clean = String(b64 || '').replace(/\s+/g, '');
    const bin = atob(clean);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return new TextDecoder('utf-8').decode(bytes);
  }

  function encodeRepoPath(repoPath) {
    return String(repoPath || '').split('/').map((seg) => encodeURIComponent(seg)).join('/');
  }

  function sanitizeFileName(name) {
    return String(name || 'file').replace(/[/\\?#%:*|"<> \t\r\n]+/g, '_');
  }

  function setGhStatus(statusKind, text) {
    ghStatusState = statusKind;
    ghStatusLabel = text;
    for (const el of [$('ghSyncStatus'), $('ghSyncStatusSheet')]) {
      if (!el) continue;
      el.textContent = text;
      el.className = 'gh-sync-status' + (statusKind !== 'readonly' ? ` ${statusKind}` : '');
    }
  }

  function loadGhToken() {
    try {
      const localTok = localStorage.getItem(GH_TOKEN_KEY);
      if (localTok) {
        ghToken = localTok.trim();
        if ($('ghTokenInput')) $('ghTokenInput').value = ghToken;
        setGhStatus('ok', 'Подключено');
      }
    } catch {}

    if (tg && tg.CloudStorage) {
      try {
        tg.CloudStorage.getItem(GH_TOKEN_KEY, (err, val) => {
          if (!err && val && val.trim() && val.trim() !== ghToken) {
            ghToken = val.trim();
            try { localStorage.setItem(GH_TOKEN_KEY, ghToken); } catch {}
            if ($('ghTokenInput')) $('ghTokenInput').value = ghToken;
            setGhStatus('ok', 'Подключено');
            renderNotes();
          }
        });
      } catch {}
    }
  }

  function saveGhTokenValue(token) {
    ghToken = String(token || '').trim();
    try {
      if (ghToken) localStorage.setItem(GH_TOKEN_KEY, ghToken);
      else localStorage.removeItem(GH_TOKEN_KEY);
    } catch {}

    if (tg && tg.CloudStorage) {
      try {
        if (ghToken) tg.CloudStorage.setItem(GH_TOKEN_KEY, ghToken, () => {});
        else tg.CloudStorage.removeItem(GH_TOKEN_KEY, () => {});
      } catch {}
    }
  }

  // -------------------------------------------------------------------------
  // GitHub Branch Storage (branch: attachments)
  // -------------------------------------------------------------------------
  const GitHubStorage = (function () {
    const API_BASE = `https://api.github.com/repos/${GH_OWNER}/${GH_REPO}`;

    function apiHeaders(withToken, hasBody) {
      const h = { Accept: 'application/vnd.github+json' };
      if (hasBody) h['Content-Type'] = 'application/json';
      if (withToken && ghToken) h.Authorization = `Bearer ${ghToken}`;
      return h;
    }

    function rawUrl(repoPath) {
      return `https://raw.githubusercontent.com/${GH_OWNER}/${GH_REPO}/${GH_BRANCH}/${encodeRepoPath(repoPath)}`;
    }

    async function verifyToken(tokenToCheck) {
      const res = await fetch(`${API_BASE}/branches/${GH_BRANCH}`, {
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${tokenToCheck}`,
        },
        cache: 'no-store',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    }

    async function getContent(repoPath) {
      const res = await fetch(
        `${API_BASE}/contents/${encodeRepoPath(repoPath)}?ref=${GH_BRANCH}&_=${Date.now()}`,
        {
          headers: apiHeaders(Boolean(ghToken), false),
          cache: 'no-store',
        }
      );
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`GitHub GET ${res.status}`);
      return res.json();
    }

    async function putContent(repoPath, base64Content, message, existingSha) {
      if (!ghToken) throw new Error('Токен GitHub не задан');
      let sha = existingSha || null;
      if (!sha) {
        const cur = await getContent(repoPath);
        if (cur && cur.sha) sha = cur.sha;
      }
      const body = { message, content: base64Content, branch: GH_BRANCH };
      if (sha) body.sha = sha;

      const res = await fetch(`${API_BASE}/contents/${encodeRepoPath(repoPath)}`, {
        method: 'PUT',
        headers: apiHeaders(true, true),
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.message || `GitHub PUT ${res.status}`);
      }
      return res.json();
    }

    async function deleteContent(repoPath, message) {
      if (!ghToken || !repoPath) return;
      const cur = await getContent(repoPath);
      if (!cur || !cur.sha) return;
      const res = await fetch(`${API_BASE}/contents/${encodeRepoPath(repoPath)}`, {
        method: 'DELETE',
        headers: apiHeaders(true, true),
        body: JSON.stringify({ message, sha: cur.sha, branch: GH_BRANCH }),
      });
      if (!res.ok && res.status !== 404) {
        throw new Error(`GitHub DELETE ${res.status}`);
      }
    }

    async function uploadFile(fileRecord) {
      if (!fileRecord || !fileRecord.blob) throw new Error('Нет данных файла');
      if (fileRecord.size > MAX_GH_FILE_BYTES) {
        throw new Error(`Файл ${fileRecord.name} больше 20 МБ`);
      }
      const buf = await fileRecord.blob.arrayBuffer();
      const b64 = bytesToBase64(new Uint8Array(buf));
      const repoPath = `files/${fileRecord.id}_${sanitizeFileName(fileRecord.name)}`;
      const res = await putContent(repoPath, b64, `Upload attachment ${fileRecord.name}`);
      return {
        remotePath: repoPath,
        remoteSha: res.content && res.content.sha ? res.content.sha : null,
        remoteUrl: rawUrl(repoPath),
      };
    }

    async function pullNotesIndex() {
      const data = await getContent('notes.json');
      if (!data || !data.content) return null;
      const jsonStr = base64ToUtf8(data.content);
      return { sha: data.sha, payload: JSON.parse(jsonStr) };
    }

    async function pushNotesIndex(notesList, deletedIds) {
      if (!ghToken) return null;
      const cleanNotes = (notesList || []).map((n) => ({
        id: n.id,
        title: n.title,
        body: n.body,
        tag: n.tag,
        createdAt: n.createdAt,
        updatedAt: n.updatedAt,
        files: getNoteFiles(n).map((f) => ({
          id: f.id,
          name: f.name,
          type: f.type,
          size: f.size,
          remotePath: f.remotePath || null,
          remoteSha: f.remoteSha || null,
          remoteUrl: f.remoteUrl || null,
        })),
      }));
      const payload = JSON.stringify({
        updatedAt: Date.now(),
        deletedIds: Array.isArray(deletedIds) ? deletedIds.slice(-100) : [],
        notes: cleanNotes,
      }, null, 2);
      return putContent('notes.json', utf8ToBase64(payload), 'Sync notes index');
    }

    async function pullStateBackup() {
      const data = await getContent('state.json');
      if (!data || !data.content) return null;
      const jsonStr = base64ToUtf8(data.content);
      return { sha: data.sha, payload: JSON.parse(jsonStr) };
    }

    async function pushStateBackup(curState) {
      if (!ghToken) return null;
      const backup = {
        counters: buildCountersPayload(curState),
        inventory: buildInventoryPayload(curState),
        bets: buildBetsPayload(curState),
      };
      return putContent('state.json', utf8ToBase64(JSON.stringify(backup, null, 2)), 'Sync character counters, inventory, and bets');
    }

    return {
      rawUrl,
      verifyToken,
      getContent,
      putContent,
      deleteContent,
      uploadFile,
      pullNotesIndex,
      pushNotesIndex,
      pullStateBackup,
      pushStateBackup,
    };
  })();

  // -------------------------------------------------------------------------
  // IndexedDB Storage for Note File Attachments
  // -------------------------------------------------------------------------
  const NotesFileDB = (function () {
    const DB_NAME = 'ecaflip_notes_files_v1';
    const STORE_NAME = 'files';
    let dbPromise = null;

    function openDb() {
      if (dbPromise) return dbPromise;
      dbPromise = new Promise((resolve, reject) => {
        if (!window.indexedDB) {
          reject(new Error('IndexedDB unavailable'));
          return;
        }
        const req = window.indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
            store.createIndex('noteId', 'noteId', { unique: false });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('IndexedDB error'));
      });
      return dbPromise;
    }

    async function runTx(mode, fn) {
      const db = await openDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, mode);
        const store = tx.objectStore(STORE_NAME);
        const req = fn(store);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }

    return {
      putFile(record) {
        return runTx('readwrite', (store) => store.put(record));
      },
      getAllFiles() {
        return runTx('readonly', (store) => store.getAll()).catch(() => []);
      },
      getFile(id) {
        return runTx('readonly', (store) => store.get(id)).catch(() => null);
      },
      deleteFile(id) {
        return runTx('readwrite', (store) => store.delete(id)).catch(() => {});
      },
      async deleteFilesByNote(noteId) {
        try {
          const db = await openDb();
          await new Promise((resolve, reject) => {
            const tx = db.transaction(STORE_NAME, 'readwrite');
            const store = tx.objectStore(STORE_NAME);
            const idx = store.index('noteId');
            const req = idx.openCursor(IDBKeyRange.only(noteId));
            req.onsuccess = (e) => {
              const cursor = e.target.result;
              if (cursor) {
                cursor.delete();
                cursor.continue();
              } else {
                resolve();
              }
            };
            req.onerror = () => reject(req.error);
          });
        } catch {}
      },
    };
  })();

  function fmtSigned(n) {
    return n >= 0 ? `+${n}` : `${n}`;
  }

  function rollDie(sides) {
    return Math.floor(Math.random() * sides) + 1;
  }

  function rollDice(count, sides) {
    const rolls = [];
    for (let i = 0; i < count; i += 1) rolls.push(rollDie(sides));
    const sum = rolls.reduce((a, b) => a + b, 0);
    return { rolls, sum };
  }

  function haptic(type, style) {
    try {
      if (!tg || !tg.HapticFeedback) return;
      if (type === 'impact') tg.HapticFeedback.impactOccurred(style || 'light');
      else if (type === 'notify') tg.HapticFeedback.notificationOccurred(style || 'success');
      else tg.HapticFeedback.selectionChanged();
    } catch {}
  }

  function effectiveMaxHp() {
    return Math.max(10, DATA.basics.baseMaxHp + (Number(state.maxHpMod) || 0));
  }

  function hasBuff(substr) {
    const q = substr.toLowerCase();
    return state.customBuffs.some((b) => b.label.toLowerCase().includes(q));
  }

  function addLog(text) {
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    state.log.unshift({ time: `${hh}:${mm}`, text });
    if (state.log.length > 30) state.log.length = 30;
  }

  function showRollToast(title, detail, total, tone) {
    const toast = $('rollToast');
    const totalEl = $('rollToastTotal');
    $('rollToastTitle').textContent = title;
    $('rollToastDetail').textContent = detail;
    totalEl.textContent = String(total);
    totalEl.className = 'roll-toast-total' + (tone ? ` ${tone}` : '');
    toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.add('hidden'), 4200);
  }

  function mergeLoadedState(raw) {
    if (!raw || typeof raw !== 'object') return createDefaultState();
    const def = createDefaultState();
    const inv = Array.isArray(raw.inventory)
      ? raw.inventory.map((it) => ({
          id: it.id || `eq_${Math.random().toString(36).slice(2, 7)}`,
          name: String(it.name || 'Предмет'),
          qty: Math.max(1, Number(it.qty) || 1),
          cat: it.cat || 'Снаряжение',
          sub: it.sub || '',
          url: it.url || '',
          attuned: Boolean(it.attuned),
        }))
      : def.inventory;

    return {
      ...def,
      ...raw,
      deathSaves: { ...def.deathSaves, ...(raw.deathSaves || {}) },
      hitDice: { ...def.hitDice, ...(raw.hitDice || {}) },
      resources: { ...def.resources, ...(raw.resources || {}) },
      coins: { ...def.coins, ...(raw.coins || {}) },
      conditions: Array.isArray(raw.conditions) ? raw.conditions : [],
      customBuffs: Array.isArray(raw.customBuffs) ? raw.customBuffs : [],
      inventory: inv,
      notes: Array.isArray(raw.notes) ? raw.notes : [],
      deletedNoteIds: Array.isArray(raw.deletedNoteIds) ? raw.deletedNoteIds : [],
      bets: Array.isArray(raw.bets) ? raw.bets : [],
      log: Array.isArray(raw.log) ? raw.log : [],
    };
  }

  function isLocalApiAvailable() {
    return (
      location.protocol.startsWith('http') &&
      (location.hostname === '127.0.0.1' ||
        location.hostname === 'localhost' ||
        location.hostname.endsWith('.trycloudflare.com'))
    );
  }

  function buildCountersPayload(src) {
    return {
      countersUpdatedAt: src.countersUpdatedAt || src.updatedAt || Date.now(),
      hp: src.hp,
      tempHp: src.tempHp,
      maxHpMod: src.maxHpMod,
      shieldEquipped: src.shieldEquipped,
      echoActive: src.echoActive,
      inspiration: src.inspiration,
      exhaustion: src.exhaustion,
      deathSaves: src.deathSaves,
      hitDice: src.hitDice,
      resources: src.resources,
      oraclePortent: src.oraclePortent,
      oraclePortentUsed: src.oraclePortentUsed,
      oracleRepeatCount: src.oracleRepeatCount,
      lastOddsRoll: src.lastOddsRoll,
      lastCoinFlip: src.lastCoinFlip,
      conditions: src.conditions,
      customBuffs: src.customBuffs,
      coins: src.coins,
    };
  }

  function buildInventoryPayload(src) {
    return {
      inventoryUpdatedAt: src.inventoryUpdatedAt || src.updatedAt || Date.now(),
      inventory: src.inventory || [],
    };
  }

  function buildBetsPayload(src) {
    return {
      betsUpdatedAt: src.betsUpdatedAt || src.updatedAt || Date.now(),
      bets: src.bets || [],
    };
  }

  function buildNotesCloudStr(src) {
    const base = {
      notesUpdatedAt: src.notesUpdatedAt || src.updatedAt || Date.now(),
      deletedNoteIds: (src.deletedNoteIds || []).slice(-60),
      notes: src.notes || [],
    };
    let s = JSON.stringify(base);
    if (s.length <= 4000) return s;
    const trimmed = (src.notes || []).map((n) => ({ ...n, body: String(n.body || '').slice(0, 120) }));
    s = JSON.stringify({ ...base, notes: trimmed });
    if (s.length <= 4000) return s;
    return JSON.stringify({ ...base, notes: (src.notes || []).slice(0, 10).map((n) => ({ ...n, body: '' })) });
  }

  function flushCloudSaves() {
    if (!tg || !tg.CloudStorage) return;
    pendingCloudSave = false;
    try {
      const countersStr = JSON.stringify(buildCountersPayload(state));
      if (countersStr.length <= 4096) {
        tg.CloudStorage.setItem(COUNTERS_CLOUD_KEY, countersStr, () => {});
      }
      const invStr = JSON.stringify(buildInventoryPayload(state));
      if (invStr.length <= 4096) {
        tg.CloudStorage.setItem(INVENTORY_CLOUD_KEY, invStr, () => {});
      }
      const betsStr = JSON.stringify(buildBetsPayload(state));
      if (betsStr.length <= 4096) {
        tg.CloudStorage.setItem(BETS_CLOUD_KEY, betsStr, () => {});
      }
      const notesStr = buildNotesCloudStr(state);
      if (notesStr.length <= 4096) {
        tg.CloudStorage.setItem(NOTES_CLOUD_KEY, notesStr, () => {});
      }
    } catch {}
  }

  function persistState(domain) {
    const now = Date.now();
    state.updatedAt = now;
    if (!domain || domain === 'counters' || domain === 'all') state.countersUpdatedAt = now;
    if (!domain || domain === 'inventory' || domain === 'all') state.inventoryUpdatedAt = now;
    if (!domain || domain === 'notes' || domain === 'all') state.notesUpdatedAt = now;
    if (!domain || domain === 'bets' || domain === 'all') state.betsUpdatedAt = now;

    const serialized = JSON.stringify(state);
    try {
      localStorage.setItem(STORAGE_KEY, serialized);
    } catch {}

    if (tg && tg.CloudStorage) {
      pendingCloudSave = true;
      clearTimeout(cloudSaveTimer);
      cloudSaveTimer = setTimeout(flushCloudSaves, 250);
    }

    if (ghToken && (!domain || domain === 'counters' || domain === 'inventory' || domain === 'bets' || domain === 'all')) {
      clearTimeout(ghStateSaveTimer);
      ghStateSaveTimer = setTimeout(() => {
        GitHubStorage.pushStateBackup(state).catch(() => {});
      }, 2500);
    }

    if (isLocalApiAvailable()) {
      clearTimeout(serverSaveTimer);
      serverSaveTimer = setTimeout(() => {
        const userId = tg && tg.initDataUnsafe && tg.initDataUnsafe.user
          ? String(tg.initDataUnsafe.user.id)
          : 'default';
        fetch(`/api/state?userId=${encodeURIComponent(userId)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: serialized,
        }).catch(() => {});
      }, 450);
    }
  }

  function commit(logMessage, domain) {
    if (logMessage) addLog(logMessage);
    persistState(domain);
    render();
  }

  function loadInitialState() {
    try {
      const localRaw = localStorage.getItem(STORAGE_KEY);
      if (localRaw) state = mergeLoadedState(JSON.parse(localRaw));
    } catch {}

    if (tg && tg.CloudStorage) {
      try {
        tg.CloudStorage.getItems(
          [COUNTERS_CLOUD_KEY, INVENTORY_CLOUD_KEY, NOTES_CLOUD_KEY, BETS_CLOUD_KEY, STORAGE_KEY],
          (err, values) => {
            if (err || !values) return;
            let changed = false;

            if (values[STORAGE_KEY]) {
              try {
                const legacy = JSON.parse(values[STORAGE_KEY]);
                if ((legacy.updatedAt || 0) > (state.updatedAt || 0)) {
                  state = mergeLoadedState(legacy);
                  changed = true;
                }
              } catch {}
            }

            if (values[COUNTERS_CLOUD_KEY]) {
              try {
                const c = JSON.parse(values[COUNTERS_CLOUD_KEY]);
                if ((c.countersUpdatedAt || 0) > (state.countersUpdatedAt || state.updatedAt || 0)) {
                  state = mergeLoadedState({ ...state, ...c });
                  changed = true;
                }
              } catch {}
            }

            if (values[INVENTORY_CLOUD_KEY]) {
              try {
                const inv = JSON.parse(values[INVENTORY_CLOUD_KEY]);
                if ((inv.inventoryUpdatedAt || 0) > (state.inventoryUpdatedAt || state.updatedAt || 0)) {
                  state = mergeLoadedState({ ...state, inventory: inv.inventory, inventoryUpdatedAt: inv.inventoryUpdatedAt });
                  changed = true;
                }
              } catch {}
            }

            if (values[BETS_CLOUD_KEY]) {
              try {
                const bt = JSON.parse(values[BETS_CLOUD_KEY]);
                if ((bt.betsUpdatedAt || 0) > (state.betsUpdatedAt || state.updatedAt || 0)) {
                  state = mergeLoadedState({ ...state, bets: bt.bets, betsUpdatedAt: bt.betsUpdatedAt });
                  changed = true;
                }
              } catch {}
            }

            if (values[NOTES_CLOUD_KEY]) {
              try {
                const nt = JSON.parse(values[NOTES_CLOUD_KEY]);
                if ((nt.notesUpdatedAt || 0) > (state.notesUpdatedAt || state.updatedAt || 0)) {
                  const delSet = new Set([...(state.deletedNoteIds || []), ...(nt.deletedNoteIds || [])]);
                  state.notes = Array.isArray(nt.notes) ? nt.notes.filter((n) => !delSet.has(n.id)) : state.notes;
                  state.deletedNoteIds = Array.from(delSet);
                  state.notesUpdatedAt = nt.notesUpdatedAt;
                  changed = true;
                }
              } catch {}
            }

            if (changed) {
              try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch {}
              render();
            }
          }
        );
      } catch {}
    }

    if (isLocalApiAvailable()) {
      const userId = tg && tg.initDataUnsafe && tg.initDataUnsafe.user
        ? String(tg.initDataUnsafe.user.id)
        : 'default';
      fetch(`/api/state?userId=${encodeURIComponent(userId)}`)
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (data && data.state && (data.state.updatedAt || 0) > (state.updatedAt || 0)) {
            state = mergeLoadedState(data.state);
            try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch {}
            render();
          }
        })
        .catch(() => {});
    }
  }

  // -------------------------------------------------------------------------
  // Combat & Resource Actions
  // -------------------------------------------------------------------------
  function applyDamage(amount) {
    const dmg = Math.max(0, Math.floor(amount));
    if (!dmg) return;
    let remaining = dmg;
    let absorbed = 0;

    if (state.tempHp > 0) {
      absorbed = Math.min(state.tempHp, remaining);
      state.tempHp -= absorbed;
      remaining -= absorbed;
    }

    state.hp = Math.max(0, state.hp - remaining);

    haptic('impact', remaining > 0 ? 'medium' : 'light');
    if (state.hp === 0) {
      haptic('notify', 'error');
    }
    commit(`Получено урона: ${dmg}${absorbed ? ` (${absorbed} в врем.)` : ''} → ${state.hp}/${effectiveMaxHp()} ХП`, 'counters');
  }

  function applyHeal(amount) {
    const heal = Math.max(0, Math.floor(amount));
    if (!heal) return;
    const maxHp = effectiveMaxHp();
    const prev = state.hp;
    state.hp = Math.min(maxHp, state.hp + heal);
    if (state.hp > 0) {
      state.deathSaves.successes = 0;
      state.deathSaves.failures = 0;
    }
    haptic('notify', 'success');
    commit(`Лечение +${heal} ХП (${prev} → ${state.hp}/${maxHp})`);
  }

  function applyTempHp(amount) {
    const val = Math.max(0, Math.floor(amount));
    if (!val) return;
    state.tempHp = Math.max(state.tempHp, val);
    haptic('impact', 'light');
    commit(`Временные хиты: ${state.tempHp}`);
  }

  function spendTrickPoints(cost, label) {
    if (state.resources.trickPoints < cost) {
      showRollToast('Недостаточно очков трюков', `Нужно ${cost}, осталось ${state.resources.trickPoints}`, '0', 'fumble');
      haptic('notify', 'error');
      return false;
    }
    state.resources.trickPoints -= cost;
    haptic('impact', 'light');
    commit(`Трюк «${label}» (−${cost} очка, осталось ${state.resources.trickPoints}/4)`);
    return true;
  }

  function spendHitDie(dieKey, forOddsRecharge) {
    if (state.hitDice[dieKey] <= 0) {
      showRollToast('Нет костей хитов', `Кости ${dieKey.toUpperCase()} закончились`, '0', 'fumble');
      haptic('notify', 'error');
      return;
    }
    state.hitDice[dieKey] -= 1;
    if (forOddsRecharge) {
      state.resources.neverTellOdds = 1;
      haptic('notify', 'success');
      commit(`Потрачена КХ (${dieKey === 'd10' ? 'к10' : 'к8'}) для перезарядки «Шансов»`);
      return;
    }
    const sides = dieKey === 'd10' ? 10 : 8;
    const r = rollDie(sides);
    const heal = Math.max(1, r + 2);
    const maxHp = effectiveMaxHp();
    state.hp = Math.min(maxHp, state.hp + heal);
    showRollToast(`Кость хитов к${sides}+2`, `Бросок ${r} + 2 (ТЕЛ)`, `+${heal}`, 'crit');
    haptic('notify', 'success');
    commit(`Кость хитов к${sides}: ${r}+2 = +${heal} ХП → ${state.hp}/${maxHp}`);
  }

  function rollD20Check(title, bonus) {
    const r = rollDie(20);
    const total = r + bonus;
    const tone = r === 20 ? 'crit' : r === 1 ? 'fumble' : '';
    showRollToast(title, `к20(${r}) ${fmtSigned(bonus)}`, total, tone);
    haptic('impact', r === 20 || r === 1 ? 'heavy' : 'light');
    addLog(`${title}: к20(${r})${fmtSigned(bonus)} = ${total}`);
    persistState();
    renderLog();
  }

  function executeOddsCard(forcedFace) {
    if (state.resources.neverTellOdds <= 0) {
      showRollToast('Способность потрачена', 'Нужен долгий отдых или кость хитов на коротком отдыхе', '0/1', 'fumble');
      haptic('notify', 'error');
      return;
    }
    const face = forcedFace || rollDie(6);
    const card = DATA.resources.neverTellOdds.cards.find((c) => c.roll === face);
    state.resources.neverTellOdds = 0;
    state.lastOddsRoll = {
      roll: face,
      name: card.name,
      desc: card.desc,
      forced: Boolean(forcedFace),
    };

    if (card.grantTempHp) {
      state.tempHp = Math.max(state.tempHp, card.grantTempHp);
    }

    let detail = card.desc;
    let totalLabel = `${face}: ${card.name}`;
    if (card.damageDice) {
      const dmg = rollDice(card.damageDice.count, card.damageDice.sides);
      detail = `Урон: [${dmg.rolls.join('+')}] = ${dmg.sum} ${card.damageDice.type}. ${card.desc}`;
      totalLabel = `${dmg.sum} урона`;
    }

    showRollToast(
      `Шансы (${face}/6${forcedFace ? ', Кость шарлатана' : ''}): ${card.name}`,
      detail,
      totalLabel,
      face >= 4 ? 'crit' : ''
    );
    haptic('notify', 'success');
    commit(`«Шансы» → ${face}. ${card.name}`);
  }

  async function refreshFilesCache() {
    const all = await NotesFileDB.getAllFiles();
    cachedFilesMap = new Map();
    for (const f of all) {
      cachedFilesMap.set(f.id, f);
    }
    renderNotes();
  }

  function renderPendingFiles() {
    const container = $('notePendingFiles');
    if (!container) return;
    container.innerHTML = '';
    pendingFiles.forEach((file, idx) => {
      const chip = document.createElement('span');
      chip.className = 'pending-file-chip';
      chip.innerHTML = `<span class="pending-file-name">${svgIcon('clip', 'ic-sm')} ${escapeHtml(file.name)} (${formatBytes(file.size)})</span><button type="button" class="buff-remove" aria-label="Убрать файл">×</button>`;
      chip.querySelector('button').addEventListener('click', () => {
        pendingFiles.splice(idx, 1);
        renderPendingFiles();
      });
      container.appendChild(chip);
    });
  }

  function resetNoteForm() {
    editingNoteId = null;
    pendingFiles = [];
    $('noteTitleInput').value = '';
    $('noteBodyInput').value = '';
    $('noteTagSelect').value = 'Общее';
    $('noteFormTitle').innerHTML = `${svgIcon('edit', 'ic-gold')}<span>Новая заметка</span>`;
    $('btnSaveNote').textContent = 'Сохранить заметку';
    $('btnCancelNoteEdit').classList.add('hidden');
    renderPendingFiles();
  }

  function getNoteFiles(note) {
    if (!note) return [];
    if (Array.isArray(note.files) && note.files.length > 0) return note.files;
    if (Array.isArray(note.fileIds) && note.fileIds.length > 0) {
      return note.fileIds.map((fid) => {
        const rec = cachedFilesMap.get(fid);
        return {
          id: fid,
          name: rec ? rec.name : 'Файл',
          type: rec ? rec.type : 'application/octet-stream',
          size: rec ? rec.size : 0,
          remotePath: null,
          remoteSha: null,
          remoteUrl: null,
        };
      });
    }
    return [];
  }

  async function syncNotesFromGitHub(isManual) {
    try {
      if (isManual) setGhStatus('busy', 'Загрузка...');
      const res = await GitHubStorage.pullNotesIndex();
      if (res && res.payload && Array.isArray(res.payload.notes)) {
        const remoteNotes = res.payload.notes;
        const delSet = new Set([
          ...(state.deletedNoteIds || []),
          ...(Array.isArray(res.payload.deletedIds) ? res.payload.deletedIds : []),
        ]);
        const localById = new Map((state.notes || []).map((n) => [n.id, n]));
        const merged = [];
        const seenIds = new Set();

        for (const rn of remoteNotes) {
          if (delSet.has(rn.id)) continue;
          seenIds.add(rn.id);
          const ln = localById.get(rn.id);
          if (ln && (ln.updatedAt || 0) > (rn.updatedAt || 0)) {
            merged.push(ln);
          } else {
            merged.push({
              ...rn,
              files: Array.isArray(rn.files) ? rn.files : [],
            });
          }
        }
        for (const ln of state.notes || []) {
          if (!seenIds.has(ln.id) && !delSet.has(ln.id)) merged.push(ln);
        }

        merged.sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
        state.notes = merged;
        state.deletedNoteIds = Array.from(delSet).slice(-100);
        persistState('notes');
        renderNotes();
      }
      setGhStatus(ghToken ? 'ok' : 'readonly', ghToken ? 'Подключено' : 'Только чтение');
      if (isManual) {
        showRollToast('Синхронизировано', 'Заметки обновлены с GitHub (ветка attachments)', 'OK', 'crit');
      }
    } catch (err) {
      setGhStatus('err', 'Ошибка сети');
      if (isManual) {
        showRollToast('Ошибка GitHub', err.message || 'Не удалось загрузить заметки', 'ERR', 'fumble');
      }
    }
  }

  async function syncStateFromGitHub(isManual) {
    try {
      const res = await GitHubStorage.pullStateBackup();
      if (!res || !res.payload) {
        if (isManual && ghToken) {
          await GitHubStorage.pushStateBackup(state);
          showRollToast('Резервная копия создана', 'Счётчики и инвентарь сохранены на GitHub', 'OK', 'crit');
        }
        return;
      }
      const { counters, inventory, bets } = res.payload;
      let changed = false;
      if (counters && (counters.countersUpdatedAt || 0) > (state.countersUpdatedAt || 0)) {
        state = mergeLoadedState({ ...state, ...counters });
        changed = true;
      }
      if (inventory && (inventory.inventoryUpdatedAt || 0) > (state.inventoryUpdatedAt || 0)) {
        state = mergeLoadedState({ ...state, inventory: inventory.inventory, inventoryUpdatedAt: inventory.inventoryUpdatedAt });
        changed = true;
      }
      if (bets && (bets.betsUpdatedAt || 0) > (state.betsUpdatedAt || 0)) {
        state = mergeLoadedState({ ...state, bets: bets.bets, betsUpdatedAt: bets.betsUpdatedAt });
        changed = true;
      }
      if (changed) {
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch {}
        render();
        if (isManual) showRollToast('Загружено с GitHub', 'Счётчики и инвентарь обновлены', 'OK', 'crit');
      } else if (isManual && ghToken) {
        await GitHubStorage.pushStateBackup(state);
        showRollToast('Отправлено на GitHub', 'Локальные счётчики и инвентарь актуальны', 'OK', 'crit');
      }
    } catch (err) {
      if (isManual) showRollToast('Ошибка синхронизации', err.message, 'ERR', 'fumble');
    }
  }

  async function saveCurrentNote() {
    if (isSavingNote) return;
    const rawTitle = ($('noteTitleInput').value || '').trim();
    const rawBody = ($('noteBodyInput').value || '').trim();
    const tag = $('noteTagSelect').value || 'Общее';

    if (!rawTitle && !rawBody && pendingFiles.length === 0) {
      showRollToast('Пустая заметка', 'Введите текст или прикрепите файл', '—', 'fumble');
      haptic('notify', 'warning');
      return;
    }

    isSavingNote = true;
    const saveBtn = $('btnSaveNote');
    saveBtn.disabled = true;
    saveBtn.textContent = ghToken && pendingFiles.length ? 'Загрузка на GitHub...' : 'Сохранение...';

    try {
      const now = Date.now();
      let note;
      if (editingNoteId) {
        note = state.notes.find((n) => n.id === editingNoteId);
        if (!note) {
          resetNoteForm();
          return;
        }
        note.title = rawTitle || (pendingFiles[0] ? pendingFiles[0].name : note.title || 'Без названия');
        note.body = rawBody;
        note.tag = tag;
        note.updatedAt = now;
        note.files = getNoteFiles(note);
      } else {
        const autoTitle = rawTitle || (pendingFiles[0] ? pendingFiles[0].name : 'Заметка');
        note = {
          id: `note_${now}_${Math.random().toString(36).slice(2, 7)}`,
          title: autoTitle,
          body: rawBody,
          tag,
          createdAt: now,
          updatedAt: now,
          files: [],
        };
        state.notes.unshift(note);
      }

      for (let i = 0; i < pendingFiles.length; i += 1) {
        const file = pendingFiles[i];
        const fileId = `file_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const record = {
          id: fileId,
          noteId: note.id,
          name: file.name,
          type: file.type || 'application/octet-stream',
          size: file.size || 0,
          createdAt: Date.now(),
          blob: file,
        };

        await NotesFileDB.putFile(record);
        cachedFilesMap.set(fileId, record);

        const meta = {
          id: fileId,
          name: record.name,
          type: record.type,
          size: record.size,
          remotePath: null,
          remoteSha: null,
          remoteUrl: null,
        };

        if (ghToken) {
          saveBtn.textContent = `Загрузка ${i + 1}/${pendingFiles.length}...`;
          setGhStatus('busy', 'Загрузка...');
          try {
            const uploaded = await GitHubStorage.uploadFile(record);
            meta.remotePath = uploaded.remotePath;
            meta.remoteSha = uploaded.remoteSha;
            meta.remoteUrl = uploaded.remoteUrl;
          } catch (err) {
            setGhStatus('err', 'Ошибка выгрузки');
            showRollToast('Файл сохранён только локально', err.message, 'WARN', 'fumble');
          }
        }
        note.files.push(meta);
      }

      if (ghToken) {
        setGhStatus('busy', 'Синхронизация...');
        try {
          await GitHubStorage.pushNotesIndex(state.notes, state.deletedNoteIds);
          setGhStatus('ok', 'Подключено');
        } catch (err) {
          setGhStatus('err', 'Ошибка sync');
          showRollToast('Локально сохранено, но GitHub error', err.message, 'WARN', 'fumble');
        }
      }

      const actionWord = editingNoteId ? 'Обновлена' : 'Создана';
      resetNoteForm();
      haptic('notify', 'success');
      commit(`${actionWord} заметка: ${note.title}`, 'notes');
    } finally {
      isSavingNote = false;
      saveBtn.disabled = false;
      if (!editingNoteId) saveBtn.textContent = 'Сохранить заметку';
    }
  }

  async function downloadStoredFile(fileMeta) {
    if (!fileMeta) return;
    const localRec = cachedFilesMap.get(fileMeta.id);
    if (localRec && localRec.blob) {
      const url = URL.createObjectURL(localRec.blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileMeta.name || 'attachment';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      return;
    }

    if (fileMeta.remoteUrl) {
      try {
        const res = await fetch(fileMeta.remoteUrl);
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileMeta.name || 'attachment';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
      } catch {
        window.open(fileMeta.remoteUrl, '_blank', 'noopener');
      }
    }
  }

  async function openStoredFilePreview(fileMeta) {
    if (!fileMeta) return;
    const localRec = cachedFilesMap.get(fileMeta.id);
    const mime = (fileMeta.type || '').toLowerCase();
    const name = fileMeta.name || 'Файл';

    if (mime.startsWith('image/')) {
      const srcUrl = localRec && localRec.blob ? URL.createObjectURL(localRec.blob) : fileMeta.remoteUrl;
      if (!srcUrl) return;
      openDialog(
        escapeHtml(name),
        `<img src="${srcUrl}" alt="${escapeHtml(name)}" class="preview-img-full" />
         <button type="button" class="btn-action gold wide" id="btnModalDownloadFile">Скачать (${formatBytes(fileMeta.size)})</button>`
      );
      $('btnModalDownloadFile').addEventListener('click', () => downloadStoredFile(fileMeta));
      return;
    }

    const isTextLike = mime.startsWith('text/') || /\.(txt|md|json|csv|log)$/i.test(name);
    if (isTextLike && fileMeta.size <= 512 * 1024) {
      let text = '';
      if (localRec && localRec.blob) {
        text = await localRec.blob.text();
      } else if (fileMeta.remoteUrl) {
        const res = await fetch(fileMeta.remoteUrl);
        text = await res.text();
      }
      openDialog(
        escapeHtml(name),
        `<pre class="preview-text-pre">${escapeHtml(text)}</pre>
         <button type="button" class="btn-action gold wide" id="btnModalDownloadFile">Скачать (${formatBytes(fileMeta.size)})</button>`
      );
      $('btnModalDownloadFile').addEventListener('click', () => downloadStoredFile(fileMeta));
      return;
    }

    if (localRec && localRec.blob) {
      const url = URL.createObjectURL(localRec.blob);
      const opened = window.open(url, '_blank', 'noopener');
      if (!opened) downloadStoredFile(fileMeta);
      setTimeout(() => URL.revokeObjectURL(url), 15000);
    } else if (fileMeta.remoteUrl) {
      window.open(fileMeta.remoteUrl, '_blank', 'noopener');
    }
  }

  // -------------------------------------------------------------------------
  // Rendering Helpers
  // -------------------------------------------------------------------------
  function renderPips(container, total, filled, variantClass, onClick) {
    container.innerHTML = '';
    for (let i = 0; i < total; i += 1) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pip' + (variantClass ? ` ${variantClass}` : '') + (i < filled ? ' filled' : '');
      btn.setAttribute('aria-label', `${i + 1} из ${total}`);
      btn.addEventListener('click', () => onClick(i + 1));
      container.appendChild(btn);
    }
  }

  function renderHeader() {
    const ac = state.shieldEquipped ? DATA.basics.baseAcWithShield : DATA.basics.baseAcNoShield;
    $('headerAcValue').textContent = String(ac);
    $('btnToggleShield').classList.toggle('no-shield', !state.shieldEquipped);
    $('btnHeaderEcho').classList.toggle('active', state.echoActive);
  }

  function renderCombat() {
    const maxHp = effectiveMaxHp();
    $('hpCurrent').textContent = String(state.hp);
    $('hpMax').textContent = String(maxHp);
    $('maxHpModVal').textContent = fmtSigned(state.maxHpMod);

    const hasTemp = state.tempHp > 0;
    $('hpTempBadge').classList.toggle('hidden', !hasTemp);
    $('hpTempVal').textContent = String(state.tempHp);
    $('btnClearTemp').classList.toggle('hidden', !hasTemp);

    const pct = Math.max(0, Math.min(100, Math.round((state.hp / maxHp) * 100)));
    const hpFill = $('hpBarFill');
    hpFill.style.width = `${pct}%`;
    hpFill.classList.toggle('low', pct <= 25);

    const tempPct = Math.min(100, Math.round((state.tempHp / maxHp) * 100));
    $('hpBarTemp').style.width = `${tempPct}%`;

    const heroCard = $('heroVisualCard');
    if (heroCard) {
      heroCard.classList.toggle('echo-on', state.echoActive);
      heroCard.classList.toggle('hp-zero', state.hp === 0);
      heroCard.classList.toggle('hp-low', state.hp > 0 && pct <= 25);
      heroCard.classList.toggle('has-temp', hasTemp);
    }

    $('initDisplay').textContent = fmtSigned(DATA.basics.initiative);

    // Quick Combat Charges Strip
    $('qcTrickVal').textContent = `${state.resources.trickPoints}/${DATA.resources.trickPoints.max}`;
    renderPips($('qcTrickPips'), DATA.resources.trickPoints.max, state.resources.trickPoints, '', (idx) => {
      state.resources.trickPoints = state.resources.trickPoints === idx ? idx - 1 : idx;
      commit(null, 'counters');
    });
    $('qcUnleashVal').textContent = `${state.resources.unleashIncarnation}/${DATA.resources.unleashIncarnation.max}`;
    renderPips($('qcUnleashPips'), DATA.resources.unleashIncarnation.max, state.resources.unleashIncarnation, 'echo-pip', (idx) => {
      state.resources.unleashIncarnation = state.resources.unleashIncarnation === idx ? idx - 1 : idx;
      commit(null, 'counters');
    });
    $('qcSurgeVal').textContent = `${state.resources.actionSurge}/${DATA.resources.actionSurge.max}`;
    renderPips($('qcSurgePips'), 1, state.resources.actionSurge, '', (idx) => {
      state.resources.actionSurge = state.resources.actionSurge === idx ? 0 : 1;
      commit(null, 'counters');
    });
    $('btnQcSurge').disabled = state.resources.actionSurge <= 0;
    $('qcWindVal').textContent = `${state.resources.secondWind}/${DATA.resources.secondWind.max}`;
    renderPips($('qcWindPips'), 1, state.resources.secondWind, 'heal-pip', (idx) => {
      state.resources.secondWind = state.resources.secondWind === idx ? 0 : 1;
      commit(null, 'counters');
    });
    $('btnQcWind').disabled = state.resources.secondWind <= 0;

    // Death Saves (auto-hide when HP > 0)
    const isDying = state.hp === 0;
    $('deathSavesCard').classList.toggle('hidden', !isDying);
    $('deathSavesCard').classList.toggle('dying', isDying);
    $('deathFateHint').textContent = isDying ? 'В 0 хитах — кидайте спасброски!' : '';

    renderPips($('deathSuccessPips'), 3, state.deathSaves.successes, 'circle heal-pip', (idx) => {
      state.deathSaves.successes = state.deathSaves.successes === idx ? idx - 1 : idx;
      commit(null, 'counters');
    });
    renderPips($('deathFailPips'), 3, state.deathSaves.failures, 'circle danger-pip', (idx) => {
      state.deathSaves.failures = state.deathSaves.failures === idx ? idx - 1 : idx;
      commit(null, 'counters');
    });

    // Echo
    $('echoCard').classList.toggle('active', state.echoActive);
    $('btnToggleEcho').textContent = state.echoActive ? 'Убрать Эхо' : 'Призвать';
    $('echoStatusText').textContent = state.echoActive
      ? 'Эхо активно на поле (КЗ 17, 1 хит, в пределах 30 фт.)'
      : 'Эхо не активно (Бонусное действие, свободная клетка до 15 фт.)';

    // Hit Dice, Inspiration, Exhaustion
    $('hd10Val').textContent = `${state.hitDice.d10}/${DATA.hitDice.d10.max}`;
    $('hd8Val').textContent = `${state.hitDice.d8}/${DATA.hitDice.d8.max}`;
    $('restHd10Left').textContent = String(state.hitDice.d10);
    $('restHd8Left').textContent = String(state.hitDice.d8);

    const inspBtn = $('btnInspiration');
    inspBtn.textContent = state.inspiration ? 'Есть ★' : 'Нет';
    inspBtn.classList.toggle('active', state.inspiration);

    $('exhaustionText').textContent = `Уровень ${state.exhaustion} / 6`;
    renderPips($('exhaustionPips'), 6, state.exhaustion, 'danger-pip', (idx) => {
      state.exhaustion = state.exhaustion === idx ? idx - 1 : idx;
      commit(`Истощение: ${state.exhaustion}/6`);
    });

    // Conditions & Buffs
    const buffsList = $('activeBuffsList');
    buffsList.innerHTML = '';
    for (const buff of state.customBuffs) {
      const span = document.createElement('span');
      span.className = 'buff-tag';
      span.innerHTML = `${escapeHtml(buff.label)} <button type="button" class="buff-remove" aria-label="Удалить">×</button>`;
      span.querySelector('button').addEventListener('click', () => {
        state.customBuffs = state.customBuffs.filter((b) => b.id !== buff.id);
        commit(`Убран эффект: ${buff.label}`);
      });
      buffsList.appendChild(span);
    }

    const activeCondContainer = $('activeConditionsDetails');
    activeCondContainer.innerHTML = '';
    for (const condName of state.conditions) {
      const condObj = DATA.conditions.find((c) => c.name === condName);
      const card = document.createElement('div');
      card.className = 'active-cond-card';
      card.innerHTML = `
        <div class="active-cond-head">
          <span class="title-with-icon">${svgIcon('warn', 'ic-sm ic-danger')}<span>${escapeHtml(condName)}</span></span>
          <button type="button" class="buff-remove" aria-label="Снять состояние">×</button>
        </div>
        <div class="active-cond-desc">${escapeHtml(condObj ? condObj.desc : '')}</div>
      `;
      card.querySelector('button').addEventListener('click', () => {
        state.conditions = state.conditions.filter((c) => c !== condName);
        commit(`Снято состояние: ${condName}`, 'counters');
      });
      activeCondContainer.appendChild(card);
    }

    $('activeCondCount').textContent = String(state.conditions.length);
    const condGrid = $('conditionsGrid');
    condGrid.innerHTML = '';
    for (const cond of DATA.conditions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      const active = state.conditions.includes(cond.name);
      btn.className = 'cond-row' + (active ? ' active' : '');
      btn.innerHTML = `
        <div class="cond-row-top">
          <span>${escapeHtml(cond.name)}</span>
          <span class="cond-row-state">${active ? 'Активно ✕' : 'Выкл.'}</span>
        </div>
        <div class="cond-row-desc">${escapeHtml(cond.desc)}</div>
      `;
      btn.addEventListener('click', () => {
        if (active) state.conditions = state.conditions.filter((c) => c !== cond.name);
        else state.conditions.push(cond.name);
        haptic('selection');
        commit(`${active ? 'Снято' : 'Наложено'} состояние: ${cond.name}`, 'counters');
      });
      condGrid.appendChild(btn);
    }

    // Attacks
    const atkList = $('attackList');
    atkList.innerHTML = '';
    for (const atk of DATA.attacks) {
      const item = document.createElement('div');
      item.className = 'attack-item';
      item.innerHTML = `
        <div class="attack-top">
          <div>
            <div class="attack-name">${atk.name}</div>
            <div class="card-sub">${fmtSigned(atk.hit)} к попаданию · ${atk.dmgLabel}</div>
          </div>
          <div class="attack-btns">
            <button type="button" class="btn-chip gold" data-roll-hit="${atk.id}">Атака ${fmtSigned(atk.hit)}</button>
            <button type="button" class="btn-chip danger" data-roll-dmg="${atk.id}">Урон</button>
          </div>
        </div>
        <div class="attack-note">${atk.note}</div>
      `;
      item.querySelector('[data-roll-hit]').addEventListener('click', () => {
        rollD20Check(`Атака: ${atk.name}`, atk.hit);
      });
      item.querySelector('[data-roll-dmg]').addEventListener('click', () => {
        const res = rollDice(atk.dice.count, atk.dice.sides);
        const total = Math.max(1, res.sum + atk.dice.bonus);
        showRollToast(
          `Урон: ${atk.name}`,
          `${atk.dice.count}к${atk.dice.sides}(${res.rolls.join('+')}) ${fmtSigned(atk.dice.bonus)} ${atk.dice.damageType}`,
          total
        );
        haptic('impact', 'medium');
        addLog(`Урон (${atk.name}): ${total} ${atk.dice.damageType}`);
        persistState('log');
        renderLog();
      });
      atkList.appendChild(item);
    }
  }

  function renderAbilities() {
    renderPips($('secondWindPips'), 1, state.resources.secondWind, 'heal-pip', (idx) => {
      state.resources.secondWind = state.resources.secondWind === idx ? 0 : 1;
      commit();
    });
    renderPips($('actionSurgePips'), 1, state.resources.actionSurge, '', (idx) => {
      state.resources.actionSurge = state.resources.actionSurge === idx ? 0 : 1;
      commit();
    });
    renderPips($('trickPointsPips'), 4, state.resources.trickPoints, '', (idx) => {
      state.resources.trickPoints = state.resources.trickPoints === idx ? idx - 1 : idx;
      commit();
    });
    renderPips($('unleashPips'), 2, state.resources.unleashIncarnation, 'echo-pip', (idx) => {
      state.resources.unleashIncarnation = state.resources.unleashIncarnation === idx ? idx - 1 : idx;
      commit();
    });
    renderPips($('oddsPips'), 1, state.resources.neverTellOdds, '', (idx) => {
      state.resources.neverTellOdds = state.resources.neverTellOdds === idx ? 0 : 1;
      commit();
    });
    renderPips($('sprayCardsPips'), 1, state.resources.sprayOfCards, 'echo-pip', (idx) => {
      state.resources.sprayOfCards = state.resources.sprayOfCards === idx ? 0 : 1;
      commit();
    });
    renderPips($('oracleDivinationPips'), 1, state.resources.oracleDivination, '', (idx) => {
      state.resources.oracleDivination = state.resources.oracleDivination === idx ? 0 : 1;
      commit();
    });

    // Charlatan Die face picker 1-6 for Odds
    const dieBtns = $('charlatanOddsBtns');
    dieBtns.innerHTML = '';
    for (let f = 1; f <= 6; f += 1) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn-chip gold';
      b.textContent = String(f);
      b.addEventListener('click', () => executeOddsCard(f));
      dieBtns.appendChild(b);
    }

    const oddsBox = $('oddsLastResult');
    if (state.lastOddsRoll) {
      oddsBox.classList.remove('hidden');
      const isWild = state.lastOddsRoll.roll === 1;
      oddsBox.innerHTML = `
        <strong>${state.lastOddsRoll.roll}. ${state.lastOddsRoll.name}</strong>
        <div class="card-sub">${state.lastOddsRoll.desc}</div>
        ${isWild ? '<button type="button" class="btn-chip echo" id="btnOddsRollWildMagic" style="margin-top:8px;">Бросить Дикую магию (к100)</button>' : ''}
      `;
      if (isWild) {
        $('btnOddsRollWildMagic').addEventListener('click', () => {
          openModal('wildMagicModal');
          rollWildMagic(null);
        });
      }
    } else {
      oddsBox.classList.add('hidden');
    }

    const oddsTable = $('oddsTable');
    oddsTable.innerHTML = '';
    for (const c of DATA.resources.neverTellOdds.cards) {
      const row = document.createElement('div');
      row.className = 'odds-row';
      row.innerHTML = `<strong>${c.roll}. ${c.name}</strong> — ${c.desc}`;
      oddsTable.appendChild(row);
    }

    $('coinResultText').textContent = state.lastCoinFlip || '';

    // Oracle Portent
    $('oraclePortentVal').textContent = state.oraclePortent === null
      ? '—'
      : state.oraclePortentUsed
        ? `${state.oraclePortent} (исп.)`
        : String(state.oraclePortent);
    $('oracleRepeatChance').textContent = `${state.oracleRepeatCount * 25}%`;

    // Passive Features & Special Items
    const passiveList = $('passiveFeaturesList');
    passiveList.innerHTML = '';
    for (const pf of DATA.passiveFeatures) {
      const el = document.createElement('div');
      el.className = 'passive-item';
      el.innerHTML = `<strong>${pf.title} (${pf.source})</strong><div>${pf.desc}</div>`;
      passiveList.appendChild(el);
    }
    for (const item of DATA.specialItems) {
      const el = document.createElement('div');
      el.className = 'passive-item';
      el.innerHTML = `<strong>${item.name} — ${item.rarity}</strong><div>${item.desc}</div>`;
      passiveList.appendChild(el);
    }
  }

  function renderNotes() {
    for (const u of activeObjectUrls) {
      try { URL.revokeObjectURL(u); } catch {}
    }
    activeObjectUrls = [];

    const badge = $('ghSyncStatus');
    if (badge) {
      badge.textContent = ghStatusLabel;
      badge.className = 'gh-sync-status' + (ghStatusState !== 'readonly' ? ` ${ghStatusState}` : '');
    }

    let totalFiles = 0;
    let totalBytes = 0;
    for (const note of state.notes || []) {
      for (const f of getNoteFiles(note)) {
        totalFiles += 1;
        totalBytes += Number(f.size) || 0;
      }
    }
    $('notesStorageInfo').textContent = totalFiles
      ? `${totalFiles} файл. (${formatBytes(totalBytes)})`
      : (ghToken ? 'GitHub подключён' : 'Только локально');

    const q = ($('notesSearchInput').value || '').trim().toLowerCase();
    const listEl = $('notesList');
    listEl.innerHTML = '';

    const notes = (state.notes || []).filter((note) => {
      const files = getNoteFiles(note);
      if (noteFilterTag === '__files') {
        if (files.length === 0) return false;
      } else if (noteFilterTag !== 'Все' && note.tag !== noteFilterTag) {
        return false;
      }

      if (!q) return true;
      const fileNames = files.map((f) => f.name || '').join(' ');
      const haystack = `${note.title} ${note.body} ${note.tag} ${fileNames}`.toLowerCase();
      return haystack.includes(q);
    });

    if (!notes.length) {
      listEl.innerHTML = '<div class="card"><div class="card-sub">Заметок пока нет. Добавьте текст или прикрепите картинку, PDF или любой документ выше.</div></div>';
      return;
    }

    const uploadOneToGitHub = async (note, fileMeta) => {
      const localRec = cachedFilesMap.get(fileMeta.id);
      if (!localRec || !localRec.blob) {
        showRollToast('Нет локального файла', 'Файл отсутствует на этом устройстве', 'ERR', 'fumble');
        return;
      }
      setGhStatus('busy', 'Загрузка...');
      try {
        const uploaded = await GitHubStorage.uploadFile(localRec);
        fileMeta.remotePath = uploaded.remotePath;
        fileMeta.remoteSha = uploaded.remoteSha;
        fileMeta.remoteUrl = uploaded.remoteUrl;
        note.updatedAt = Date.now();
        await GitHubStorage.pushNotesIndex(state.notes);
        setGhStatus('ok', 'Подключено');
        showRollToast('Загружено на GitHub', fileMeta.name, '☁️', 'crit');
        commit(`Загружен на GitHub: ${fileMeta.name}`);
      } catch (err) {
        setGhStatus('err', 'Ошибка выгрузки');
        showRollToast('Ошибка выгрузки', err.message, 'ERR', 'fumble');
      }
    };

    const removeOneAttachment = async (note, fileMeta) => {
      note.files = getNoteFiles(note).filter((f) => f.id !== fileMeta.id);
      if (Array.isArray(note.fileIds)) {
        note.fileIds = note.fileIds.filter((id) => id !== fileMeta.id);
      }
      note.updatedAt = Date.now();
      cachedFilesMap.delete(fileMeta.id);
      await NotesFileDB.deleteFile(fileMeta.id);
      if (ghToken && fileMeta.remotePath) {
        setGhStatus('busy', 'Удаление...');
        try {
          await GitHubStorage.deleteContent(fileMeta.remotePath, `Delete ${fileMeta.name}`);
          await GitHubStorage.pushNotesIndex(state.notes, state.deletedNoteIds);
          setGhStatus('ok', 'Подключено');
        } catch (err) {
          setGhStatus('err', 'Ошибка sync');
          showRollToast('Ошибка удаления на GitHub', err.message, 'WARN', 'fumble');
        }
      }
      commit(`Удалён файл: ${fileMeta.name}`, 'notes');
    };

    for (const note of notes) {
      const files = getNoteFiles(note);
      const card = document.createElement('article');
      card.className = 'note-card';
      card.innerHTML = `
        <div class="note-card-head">
          <div>
            <div class="note-card-title">${escapeHtml(note.title || 'Заметка')}</div>
            <div class="note-card-meta">
              <span class="tag">${escapeHtml(note.tag || 'Общее')}</span>
              <span>${formatDateTime(note.updatedAt || note.createdAt)}</span>
            </div>
          </div>
          <div class="note-card-actions">
            <button type="button" class="btn-icon-sm" data-edit-note title="Редактировать">${svgIcon('edit', 'ic-sm')}</button>
            <button type="button" class="btn-icon-sm" data-del-note title="Удалить">${svgIcon('trash', 'ic-sm ic-danger')}</button>
          </div>
        </div>
        ${note.body ? `<div class="note-body-text">${escapeHtml(note.body)}</div>` : ''}
        <div class="note-files-grid"></div>
      `;

      card.querySelector('[data-edit-note]').addEventListener('click', () => {
        editingNoteId = note.id;
        pendingFiles = [];
        $('noteTitleInput').value = note.title || '';
        $('noteBodyInput').value = note.body || '';
        $('noteTagSelect').value = note.tag || 'Общее';
        $('noteFormTitle').innerHTML = `${svgIcon('edit', 'ic-gold')}<span>Редактирование заметки</span>`;
        $('btnSaveNote').textContent = 'Обновить заметку';
        $('btnCancelNoteEdit').classList.remove('hidden');
        renderPendingFiles();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });

      card.querySelector('[data-del-note]').addEventListener('click', async () => {
        state.notes = state.notes.filter((n) => n.id !== note.id);
        if (!Array.isArray(state.deletedNoteIds)) state.deletedNoteIds = [];
        if (!state.deletedNoteIds.includes(note.id)) state.deletedNoteIds.push(note.id);
        for (const f of files) cachedFilesMap.delete(f.id);
        await NotesFileDB.deleteFilesByNote(note.id);
        if (ghToken) {
          setGhStatus('busy', 'Удаление...');
          try {
            for (const f of files) {
              if (f.remotePath) {
                await GitHubStorage.deleteContent(f.remotePath, `Delete ${f.name}`);
              }
            }
            await GitHubStorage.pushNotesIndex(state.notes, state.deletedNoteIds);
            setGhStatus('ok', 'Подключено');
          } catch (err) {
            setGhStatus('err', 'Ошибка sync');
            showRollToast('Ошибка синхронизации удаления', err.message, 'WARN', 'fumble');
          }
        }
        if (editingNoteId === note.id) resetNoteForm();
        haptic('impact', 'light');
        commit(`Удалена заметка: ${note.title}`, 'notes');
      });

      const filesGrid = card.querySelector('.note-files-grid');
      for (const fileMeta of files) {
        const localRec = cachedFilesMap.get(fileMeta.id);
        const isCloud = Boolean(fileMeta.remoteUrl);
        const canUpload = !isCloud && Boolean(ghToken) && Boolean(localRec && localRec.blob);
        const statusBadge = isCloud
          ? '<span class="file-badge-cloud">GitHub</span>'
          : '<span class="file-badge-local">Локально</span>';

        if (!localRec && !fileMeta.remoteUrl) {
          const missing = document.createElement('div');
          missing.className = 'note-file-row';
          missing.innerHTML = `<div class="note-file-info"><div class="note-file-name">${escapeHtml(fileMeta.name)} — недоступен</div></div>`;
          filesGrid.appendChild(missing);
          continue;
        }

        const isImage = (fileMeta.type || '').toLowerCase().startsWith('image/');
        if (isImage) {
          let srcUrl = fileMeta.remoteUrl || '';
          if (localRec && localRec.blob) {
            srcUrl = URL.createObjectURL(localRec.blob);
            activeObjectUrls.push(srcUrl);
          }
          const wrap = document.createElement('div');
          wrap.className = 'note-img-wrap';
          wrap.innerHTML = `
            <img src="${srcUrl}" alt="${escapeHtml(fileMeta.name)}" class="note-file-thumb" />
            <div class="note-img-bar">
              <span class="note-file-name">${escapeHtml(fileMeta.name)} (${formatBytes(fileMeta.size)})${statusBadge}</span>
              <div class="note-file-btns">
                ${canUpload ? `<button type="button" class="btn-icon-sm" data-up title="Загрузить на GitHub">${svgIcon('upload', 'ic-sm ic-gold')}</button>` : ''}
                <button type="button" class="btn-icon-sm" data-dl title="Скачать">${svgIcon('download', 'ic-sm')}</button>
                <button type="button" class="btn-icon-sm" data-rm title="Удалить">${svgIcon('trash', 'ic-sm ic-danger')}</button>
              </div>
            </div>
          `;
          wrap.querySelector('img').addEventListener('click', () => openStoredFilePreview(fileMeta));
          if (canUpload) wrap.querySelector('[data-up]').addEventListener('click', () => uploadOneToGitHub(note, fileMeta));
          wrap.querySelector('[data-dl]').addEventListener('click', () => downloadStoredFile(fileMeta));
          wrap.querySelector('[data-rm]').addEventListener('click', () => removeOneAttachment(note, fileMeta));
          filesGrid.appendChild(wrap);
        } else {
          const row = document.createElement('div');
          row.className = 'note-file-row';
          row.innerHTML = `
            <div class="note-file-info">
              <div class="note-file-name title-with-icon">${svgIcon('file', 'ic-sm ic-gold')}<span>${escapeHtml(fileMeta.name)}</span>${statusBadge}</div>
              <div class="note-file-size">${formatBytes(fileMeta.size)}</div>
            </div>
            <div class="note-file-btns">
              ${canUpload ? `<button type="button" class="btn-icon-sm" data-up title="Загрузить на GitHub">${svgIcon('upload', 'ic-sm ic-gold')}</button>` : ''}
              <button type="button" class="btn-ghost-sm" data-open>Открыть</button>
              <button type="button" class="btn-icon-sm" data-dl title="Скачать">${svgIcon('download', 'ic-sm')}</button>
              <button type="button" class="btn-icon-sm" data-rm title="Удалить">${svgIcon('trash', 'ic-sm ic-danger')}</button>
            </div>
          `;
          if (canUpload) row.querySelector('[data-up]').addEventListener('click', () => uploadOneToGitHub(note, fileMeta));
          row.querySelector('[data-open]').addEventListener('click', () => openStoredFilePreview(fileMeta));
          row.querySelector('[data-dl]').addEventListener('click', () => downloadStoredFile(fileMeta));
          row.querySelector('[data-rm]').addEventListener('click', () => removeOneAttachment(note, fileMeta));
          filesGrid.appendChild(row);
        }
      }

      listEl.appendChild(card);
    }
  }

  function renderLog() {
    const logEl = $('sessionLogList');
    logEl.innerHTML = '';
    if (!state.log.length) {
      logEl.innerHTML = '<div class="card-sub">Записей пока нет. Броски и события появятся здесь.</div>';
      return;
    }
    for (const entry of state.log) {
      const div = document.createElement('div');
      div.className = 'log-entry';
      div.innerHTML = `<span class="log-time">${entry.time}</span>${entry.text}`;
      logEl.appendChild(div);
    }
  }

  function renderSheet() {
    const abGrid = $('abilitiesGrid');
    abGrid.innerHTML = '';
    for (const ab of DATA.abilities) {
      const box = document.createElement('div');
      box.className = 'ability-box';
      box.innerHTML = `
        <div class="ability-box-name">${ab.short}</div>
        <div class="ability-box-mod">${fmtSigned(ab.mod)}</div>
        <div class="ability-box-score">${ab.score}</div>
        <div class="ability-box-btns">
          <button type="button" data-check="${ab.key}">Пров.</button>
          <button type="button" class="${ab.saveProf ? 'prof' : ''}" data-save="${ab.key}">Спас ${fmtSigned(ab.save)}</button>
        </div>
      `;
      box.querySelector('[data-check]').addEventListener('click', () => rollD20Check(`Проверка ${ab.name}`, ab.mod));
      box.querySelector('[data-save]').addEventListener('click', () => rollD20Check(`Спасбросок ${ab.name}`, ab.save));
      abGrid.appendChild(box);
    }

    const skillsList = $('skillsList');
    skillsList.innerHTML = '';
    for (const sk of DATA.skills) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'skill-row';
      btn.innerHTML = `
        <span class="skill-left">
          <span class="skill-prof-dot ${sk.prof ? 'active' : ''}"></span>
          <span>${sk.name}</span>
          <span class="skill-attr">(${sk.ability})</span>
        </span>
        <span class="skill-bonus">${fmtSigned(sk.bonus)}</span>
      `;
      btn.addEventListener('click', () => rollD20Check(`Навык: ${sk.name}`, sk.bonus));
      skillsList.appendChild(btn);
    }

    const coinsGrid = $('coinsGrid');
    coinsGrid.innerHTML = '';
    const coinLabels = [
      ['mm', 'ММ'],
      ['sm', 'СМ'],
      ['zm', 'ЗМ'],
      ['em', 'ЭМ'],
      ['pm', 'ПМ'],
    ];
    for (const [key, label] of coinLabels) {
      const box = document.createElement('div');
      box.className = 'coin-box';
      box.innerHTML = `<label for="coin_${key}">${label}</label><input id="coin_${key}" type="number" inputmode="numeric" min="0" value="${state.coins[key] || 0}" />`;
      const inputEl = box.querySelector('input');
      const saveCoin = (e) => {
        state.coins[key] = Math.max(0, Number(e.target.value) || 0);
        persistState('counters');
      };
      inputEl.addEventListener('input', saveCoin);
      inputEl.addEventListener('change', saveCoin);
      coinsGrid.appendChild(box);
    }

    const eqList = $('equipmentList');
    eqList.innerHTML = '';
    const inv = state.inventory || [];
    const attunedCount = inv.filter((it) => it.attuned).length;
    $('attunedCount').textContent = String(attunedCount);

    if (!inv.length) {
      eqList.innerHTML = '<div class="card-sub">Инвентарь пуст. Нажмите «+ Предмет», чтобы добавить из каталога dnd.su или вручную.</div>';
    } else {
      for (const item of inv) {
        const row = document.createElement('div');
        row.className = 'inv-item';
        row.innerHTML = `
          <div class="inv-main">
            <div class="inv-name-row">
              <span class="inv-name">${escapeHtml(item.name)}</span>
              ${item.cat ? `<span class="tag">${escapeHtml(item.cat)}</span>` : ''}
            </div>
            ${item.sub ? `<div class="inv-sub">${escapeHtml(item.sub)}</div>` : ''}
          </div>
          <div class="inv-controls">
            ${item.url ? `<a class="inv-link" href="${escapeHtml(item.url)}" target="_blank" rel="noopener" title="Открыть на dnd.su">${svgIcon('link', 'ic-sm')}</a>` : ''}
            <button type="button" class="inv-attune-btn ${item.attuned ? 'active' : ''}" data-attune title="Настройка на предмет">${svgIcon('star', 'ic-sm')}</button>
            <button type="button" class="btn-tiny" data-qty-minus aria-label="Уменьшить">−</button>
            <span class="inv-qty">${item.qty}</span>
            <button type="button" class="btn-tiny" data-qty-plus aria-label="Увеличить">+</button>
            <button type="button" class="btn-icon-sm" data-del-item title="Удалить">${svgIcon('trash', 'ic-sm ic-danger')}</button>
          </div>
        `;
        row.querySelector('[data-attune]').addEventListener('click', () => {
          const next = !item.attuned;
          if (next && inv.filter((x) => x.attuned).length >= DATA.basics.attunementMax) {
            showRollToast('Лимит настройки (3/3)', 'Уже настроено 3 предмета, но флаг переключён', '3+', 'fumble');
          }
          item.attuned = next;
          haptic('selection');
          commit(`${next ? 'Настроен' : 'Снята настройка'}: ${item.name}`, 'inventory');
        });
        row.querySelector('[data-qty-minus]').addEventListener('click', () => {
          if (item.qty <= 1) {
            state.inventory = state.inventory.filter((x) => x.id !== item.id);
            commit(`Удалён предмет: ${item.name}`, 'inventory');
          } else {
            item.qty -= 1;
            commit(null, 'inventory');
          }
        });
        row.querySelector('[data-qty-plus]').addEventListener('click', () => {
          item.qty += 1;
          commit(null, 'inventory');
        });
        row.querySelector('[data-del-item]').addEventListener('click', () => {
          state.inventory = state.inventory.filter((x) => x.id !== item.id);
          haptic('impact', 'light');
          commit(`Удалён предмет: ${item.name}`, 'inventory');
        });
        eqList.appendChild(row);
      }
    }

    const b = DATA.basics;
    $('bioBlock').innerHTML = `
      <div><strong>Вид и предыстория:</strong> ${b.race}, ${b.background} (${b.alignment})</div>
      <div><strong>Габариты:</strong> ${b.size}, грузоподъёмность ${b.carryCapacity}, прыжок В/Д: ${b.jumpHigh} / ${b.jumpLong}</div>
      <div><strong>Опыт:</strong> ${b.xp.toLocaleString('ru-RU')} XP · Скорость ${b.speed} (лазание ${b.climbSpeed})</div>
      <div><strong>Внешность:</strong> ${b.appearance}</div>
      <div><strong>Умение предыстории (${b.backgroundFeature.name}):</strong> ${b.backgroundFeature.desc}</div>
      <div><strong>Доспехи:</strong> ${b.proficiencies.armor.join(', ')}</div>
      <div><strong>Оружие:</strong> ${b.proficiencies.weapons.join(', ')}</div>
      <div><strong>Инструменты:</strong> ${b.proficiencies.tools.join(', ')}</div>
      <div><strong>Языки и чувства:</strong> ${b.proficiencies.languages.join(', ')}; ${b.proficiencies.senses.join(', ')}</div>
    `;
  }

  function renderBets() {
    const bets = state.bets || [];
    const openCount = bets.filter((b) => b.status === 'open').length;
    const debtCount = bets.filter((b) => b.status === 'debt').length;
    const wonCount = bets.filter((b) => b.status === 'won').length;
    const lostCount = bets.filter((b) => b.status === 'lost').length;

    const badge = $('activeBetsCount');
    if (badge) badge.textContent = String(openCount + debtCount);

    const statsBar = $('betsStatsBar');
    if (statsBar) {
      statsBar.innerHTML = `
        <div class="bet-stat-box"><span>В игре</span><strong style="color:var(--gold)">${openCount}</strong></div>
        <div class="bet-stat-box"><span>Долг</span><strong style="color:var(--echo)">${debtCount}</strong></div>
        <div class="bet-stat-box"><span>Побед</span><strong style="color:var(--heal)">${wonCount}</strong></div>
        <div class="bet-stat-box"><span>Проигр.</span><strong style="color:var(--crimson)">${lostCount}</strong></div>
      `;
    }

    const listEl = $('betsList');
    if (!listEl) return;
    listEl.innerHTML = '';

    const filtered = bets.filter((b) => betFilterStatus === 'all' || b.status === betFilterStatus);
    if (!filtered.length) {
      listEl.innerHTML = '<div class="card"><div class="card-sub">Ставок пока нет. Заключите пари с сопартийцем или НПС выше!</div></div>';
      return;
    }

    const statusLabels = { open: 'В игре', debt: 'Долг', won: 'Выиграл', lost: 'Проиграл' };

    for (const bet of filtered) {
      const card = document.createElement('article');
      card.className = `bet-card status-${bet.status || 'open'}`;
      const goldText = bet.gold > 0 ? `${bet.gold} зм` : '';
      const stakeLine = [goldText, bet.stake].filter(Boolean).join(' · ');

      card.innerHTML = `
        <div class="note-card-head">
          <div>
            <div class="note-card-title">${escapeHtml(bet.opponent)}</div>
            <div class="note-card-meta">
              <span class="bet-status-pill">${statusLabels[bet.status] || 'В игре'}</span>
              <span>${formatDateTime(bet.createdAt)}</span>
            </div>
          </div>
          <button type="button" class="btn-icon-sm" data-del-bet title="Удалить пари">${svgIcon('trash', 'ic-sm ic-danger')}</button>
        </div>
        <div class="note-body-text">${escapeHtml(bet.desc)}</div>
        ${stakeLine ? `<div class="card-sub">Ставка: <strong style="color:var(--gold)">${escapeHtml(stakeLine)}</strong>${bet.goldSettled ? ' (в кошельке учтено)' : ''}</div>` : ''}
        <div class="bet-actions"></div>
      `;

      const actionsEl = card.querySelector('.bet-actions');
      const addActionBtn = (label, cls, onClick) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `btn-ghost-sm ${cls || ''}`;
        btn.textContent = label;
        btn.addEventListener('click', onClick);
        actionsEl.appendChild(btn);
      };

      if (bet.status === 'open' || bet.status === 'debt') {
        addActionBtn('Выиграл', 'heal-text', () => {
          bet.status = 'won';
          if (bet.gold > 0 && !bet.goldSettled) {
            state.coins.zm = (Number(state.coins.zm) || 0) + bet.gold;
            bet.goldSettled = true;
            commit(`Пари выиграно (${bet.opponent}): +${bet.gold} зм`, 'all');
          } else {
            commit(`Пари выиграно: ${bet.opponent}`, 'bets');
          }
          haptic('notify', 'success');
        });
        addActionBtn('Проиграл', 'danger-text', () => {
          bet.status = 'lost';
          if (bet.gold > 0 && !bet.goldSettled && (Number(state.coins.zm) || 0) >= bet.gold) {
            state.coins.zm = (Number(state.coins.zm) || 0) - bet.gold;
            bet.goldSettled = true;
            commit(`Пари проиграно (${bet.opponent}): −${bet.gold} зм`, 'all');
          } else {
            commit(`Пари проиграно: ${bet.opponent}`, 'bets');
          }
          haptic('notify', 'warning');
        });
      }
      if (bet.status === 'open') {
        addActionBtn('В долг', '', () => {
          bet.status = 'debt';
          commit(`Пари переведено в долг: ${bet.opponent}`, 'bets');
        });
      } else {
        addActionBtn('Вернуть в игру', '', () => {
          bet.status = 'open';
          commit(`Пари снова в игре: ${bet.opponent}`, 'bets');
        });
      }

      card.querySelector('[data-del-bet]').addEventListener('click', () => {
        state.bets = (state.bets || []).filter((x) => x.id !== bet.id);
        haptic('impact', 'light');
        commit(`Удалено пари: ${bet.opponent}`, 'bets');
      });

      listEl.appendChild(card);
    }
  }

  function render() {
    renderHeader();
    renderCombat();
    renderAbilities();
    renderNotes();
    renderBets();
    renderSheet();
    renderLog();
  }

  // -------------------------------------------------------------------------
  // Modals & Event Wiring
  // -------------------------------------------------------------------------
  function openModal(id) {
    $(id).classList.remove('hidden');
  }

  function closeModal(id) {
    $(id).classList.add('hidden');
  }

  function openDialog(title, htmlContent) {
    $('dialogTitle').textContent = title;
    $('dialogBody').innerHTML = htmlContent;
    openModal('dialogModal');
  }

  function switchTab(target) {
    document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.target === target));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.dataset.tab === target));
  }

  // Wake Lock (#13)
  function updateWakeLockUi() {
    const btn = $('btnWakeLock');
    if (!btn) return;
    btn.classList.toggle('active', wakeLockEnabled);
    btn.title = wakeLockEnabled ? 'Экран не гаснет (вкл.)' : 'Не гасить экран (выкл.)';
  }

  async function acquireWakeLock() {
    if (!('wakeLock' in navigator)) return false;
    try {
      wakeLockSentinel = await navigator.wakeLock.request('screen');
      wakeLockSentinel.addEventListener('release', () => {
        wakeLockSentinel = null;
      });
      return true;
    } catch {
      return false;
    }
  }

  async function toggleWakeLock() {
    if (!('wakeLock' in navigator)) {
      showRollToast('Не поддерживается', 'Этот браузер/WebView не поддерживает Wake Lock', '—', 'fumble');
      return;
    }
    wakeLockEnabled = !wakeLockEnabled;
    try { localStorage.setItem(WAKELOCK_KEY, wakeLockEnabled ? '1' : '0'); } catch {}

    if (wakeLockEnabled) {
      const ok = await acquireWakeLock();
      if (!ok) {
        wakeLockEnabled = false;
        try { localStorage.setItem(WAKELOCK_KEY, '0'); } catch {}
        showRollToast('Не удалось удержать экран', 'Операционная система отклонила Wake Lock', 'ERR', 'fumble');
      } else {
        showRollToast('Экран не гаснет', 'Режим активен, пока открыто приложение', 'ВКЛ', 'crit');
        haptic('notify', 'success');
      }
    } else {
      if (wakeLockSentinel) {
        try { await wakeLockSentinel.release(); } catch {}
        wakeLockSentinel = null;
      }
      showRollToast('Wake Lock выключен', 'Экран гаснет по настройкам телефона', 'ВЫКЛ');
    }
    updateWakeLockUi();
  }

  function initWakeLock() {
    try {
      wakeLockEnabled = localStorage.getItem(WAKELOCK_KEY) === '1';
    } catch {}
    updateWakeLockUi();
    if (wakeLockEnabled) acquireWakeLock();
  }

  // Wild Magic 1-100 (#8)
  function renderWildMagicTable() {
    const listEl = $('wildMagicTable');
    if (!listEl || !wildMagicTable) return;
    listEl.innerHTML = wildMagicTable.map((entry) => (
      `<div class="wm-row"><strong>${escapeHtml(entry.range)}</strong> — ${escapeHtml(entry.effect)}</div>`
    )).join('');
  }

  async function ensureWildMagicLoaded() {
    if (wildMagicTable) return wildMagicTable;
    if (wildMagicLoading) return null;
    wildMagicLoading = true;
    try {
      const res = await fetch('./wild-magic.json');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      wildMagicTable = await res.json();
      renderWildMagicTable();
      return wildMagicTable;
    } catch {
      showRollToast('Ошибка таблицы', 'Не удалось загрузить wild-magic.json', 'ERR', 'fumble');
      return null;
    } finally {
      wildMagicLoading = false;
    }
  }

  async function rollWildMagic(forcedVal) {
    const table = await ensureWildMagicLoaded();
    if (!table) return;
    const val = forcedVal ? Math.max(1, Math.min(100, Math.floor(forcedVal))) : rollDie(100);
    const match = table.find((e) => val >= e.min && val <= e.max);
    const box = $('wildMagicResult');
    if (match && box) {
      box.classList.remove('hidden');
      box.innerHTML = `
        <div class="wm-result-head">к100 = ${val} (${escapeHtml(match.range)})</div>
        <div class="active-cond-desc">${escapeHtml(match.effect)}</div>
      `;
    }
    if (match) {
      showRollToast(`Дикая магия: ${val}`, match.effect, val, 'crit');
      haptic('notify', 'success');
      if (!forcedVal) {
        addLog(`Дикая магия к100 = ${val} (${match.range}): ${match.effect.slice(0, 70)}...`);
        persistState('log');
        renderLog();
      }
    }
  }

  // Combat Actions Cheat Sheet (#12)
  function renderCombatActions() {
    const listEl = $('actionsRefList');
    if (!listEl) return;
    listEl.innerHTML = (DATA.combatActions || []).map((act) => {
      const badges = (act.tags || []).map((t) => (
        `<span class="action-badge ${t.includes('Эхо') ? 'echo' : ''}">${escapeHtml(t)}</span>`
      )).join('');
      return `
        <div class="action-ref-card">
          <div class="action-ref-head">
            <strong>${escapeHtml(act.name)}</strong>
            <span class="card-hint">${escapeHtml(act.cost)}</span>
          </div>
          <div class="action-ref-badges">${badges}</div>
          <div class="card-sub">${escapeHtml(act.desc)}</div>
        </div>
      `;
    }).join('');
  }

  function addItemToInventory(itemObj) {
    if (!Array.isArray(state.inventory)) state.inventory = [];
    const existing = state.inventory.find(
      (x) => x.name.toLowerCase() === itemObj.name.toLowerCase() && (x.cat || '') === (itemObj.cat || '')
    );
    if (existing) {
      existing.qty = (Number(existing.qty) || 1) + (Number(itemObj.qty) || 1);
      if (itemObj.url && !existing.url) existing.url = itemObj.url;
      haptic('notify', 'success');
      showRollToast('Количество увеличено', `${existing.name} (×${existing.qty})`, `×${existing.qty}`, 'crit');
      commit(`+1 в инвентарь: ${existing.name}`, 'inventory');
      return;
    }
    state.inventory.unshift({
      id: `inv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: itemObj.name,
      qty: Math.max(1, Number(itemObj.qty) || 1),
      cat: itemObj.cat || 'Снаряжение',
      sub: itemObj.sub || '',
      url: itemObj.url || '',
      attuned: Boolean(itemObj.attuned),
    });
    haptic('notify', 'success');
    showRollToast('Добавлено в инвентарь', itemObj.name, '+1', 'crit');
    commit(`Добавлен предмет: ${itemObj.name}`, 'inventory');
  }

  function renderCatalogResults() {
    const listEl = $('catalogResultsList');
    const metaEl = $('catalogMetaText');
    if (!listEl || !metaEl) return;

    if (!dndCatalog) {
      metaEl.textContent = dndCatalogLoading ? 'Загрузка каталога dnd.su...' : 'Каталог не загружен';
      listEl.innerHTML = '';
      return;
    }

    const q = ($('catalogSearchInput').value || '').trim().toLowerCase();
    const primaryCats = ['Оружие', 'Доспех', 'Снаряжение', 'Инструменты', 'Зелье', 'Чудесный предмет'];

    const filtered = dndCatalog.filter((it) => {
      if (catalogCatFilter === '__other') {
        if (primaryCats.includes(it.cat)) return false;
      } else if (catalogCatFilter !== 'Все' && it.cat !== catalogCatFilter) {
        return false;
      }
      if (!q) return true;
      return `${it.name} ${it.en || ''} ${it.sub || ''} ${it.cat || ''}`.toLowerCase().includes(q);
    });

    const shown = filtered.slice(0, 40);
    metaEl.textContent = filtered.length > 40
      ? `Показано 40 из ${filtered.length} (уточните поиск)`
      : `Найдено: ${filtered.length} (всего в базе: ${dndCatalog.length})`;

    listEl.innerHTML = '';
    if (!shown.length) {
      listEl.innerHTML = '<div class="card-sub">Ничего не найдено. Попробуйте другой запрос или добавьте предмет во вкладке «Вручную».</div>';
      return;
    }

    for (const item of shown) {
      const row = document.createElement('div');
      row.className = 'catalog-row';
      row.innerHTML = `
        <div class="catalog-info">
          <div class="catalog-name">${escapeHtml(item.name)}${item.en ? ` <span class="card-hint">(${escapeHtml(item.en)})</span>` : ''}</div>
          <div class="catalog-sub">${escapeHtml(item.cat)}${item.sub ? ` · ${escapeHtml(item.sub)}` : ''}</div>
        </div>
        <div class="catalog-actions">
          ${item.url ? `<a class="inv-link" href="${escapeHtml(item.url)}" target="_blank" rel="noopener" title="Открыть на dnd.su">${svgIcon('link', 'ic-sm')}</a>` : ''}
          <button type="button" class="btn-chip gold btn-sm" data-add-cat>+1</button>
        </div>
      `;
      row.querySelector('[data-add-cat]').addEventListener('click', () => addItemToInventory(item));
      listEl.appendChild(row);
    }
  }

  async function ensureCatalogLoaded() {
    if (dndCatalog || dndCatalogLoading) {
      renderCatalogResults();
      return;
    }
    dndCatalogLoading = true;
    renderCatalogResults();
    try {
      const res = await fetch('./dnd-catalog.json');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      dndCatalog = await res.json();
    } catch {
      dndCatalog = [];
      showRollToast('Каталог недоступен', 'Не удалось загрузить dnd-catalog.json', 'ERR', 'fumble');
    } finally {
      dndCatalogLoading = false;
      renderCatalogResults();
    }
  }

  function bindEvents() {
    // Flush CloudStorage immediately if user minimizes/closes Mini App & reacquire Wake Lock
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && pendingCloudSave) {
        clearTimeout(cloudSaveTimer);
        flushCloudSaves();
      } else if (document.visibilityState === 'visible' && wakeLockEnabled && !wakeLockSentinel) {
        acquireWakeLock();
      }
    });
    window.addEventListener('pagehide', () => {
      if (pendingCloudSave) {
        clearTimeout(cloudSaveTimer);
        flushCloudSaves();
      }
    });

    // Horizontal Tab Swipe with vertical scroll & input guard (#1 / A06-5)
    let swipeStartX = 0;
    let swipeStartY = 0;
    let swipeStartTime = 0;
    let swipeValid = false;
    const mainEl = document.querySelector('.main-content');
    if (mainEl) {
      mainEl.addEventListener('touchstart', (e) => {
        if (e.touches.length !== 1) { swipeValid = false; return; }
        const targetEl = e.target;
        if (targetEl && targetEl.closest('input, textarea, select, .modal-backdrop')) {
          swipeValid = false;
          return;
        }
        swipeStartX = e.touches[0].clientX;
        swipeStartY = e.touches[0].clientY;
        swipeStartTime = Date.now();
        swipeValid = true;
      }, { passive: true });

      mainEl.addEventListener('touchend', (e) => {
        if (!swipeValid || e.changedTouches.length !== 1) return;
        swipeValid = false;
        const dx = e.changedTouches[0].clientX - swipeStartX;
        const dy = e.changedTouches[0].clientY - swipeStartY;
        const dt = Date.now() - swipeStartTime;
        if (dt > 500 || Math.abs(dx) < 65 || Math.abs(dx) < Math.abs(dy) * 1.6) return;

        const activeBtn = document.querySelector('.nav-btn.active');
        const currentTab = activeBtn ? activeBtn.dataset.target : 'combat';
        const curIdx = TAB_ORDER.indexOf(currentTab);
        if (curIdx === -1) return;
        const nextIdx = dx < 0 ? curIdx + 1 : curIdx - 1;
        if (nextIdx >= 0 && nextIdx < TAB_ORDER.length) {
          switchTab(TAB_ORDER[nextIdx]);
          haptic('selection');
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
      }, { passive: true });
    }

    // Bottom Navigation
    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        switchTab(btn.dataset.target);
        haptic('selection');
      });
    });

    // Modal close handlers
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });
    document.querySelectorAll('.modal-backdrop').forEach((bd) => {
      bd.addEventListener('click', (e) => {
        if (e.target === bd) bd.classList.add('hidden');
      });
    });

    // Top Header Actions
    $('btnOpenPortrait').addEventListener('click', () => openModal('portraitModal'));
    $('heroVisualCard').addEventListener('click', () => openModal('portraitModal'));
    $('btnToggleShield').addEventListener('click', () => {
      state.shieldEquipped = !state.shieldEquipped;
      haptic('impact', 'light');
      commit(state.shieldEquipped ? 'Щит надет (КЗ 18)' : 'Щит снят (КЗ 16)');
    });
    $('btnHeaderEcho').addEventListener('click', () => {
      state.echoActive = !state.echoActive;
      haptic('impact', 'medium');
      commit(state.echoActive ? 'Эхо проявлено (КЗ 17, 1 ХП)' : 'Эхо убрано');
    });
    $('btnOpenRest').addEventListener('click', () => openModal('restModal'));
    $('btnWakeLock').addEventListener('click', toggleWakeLock);
    $('btnOpenActionsSheet').addEventListener('click', () => {
      renderCombatActions();
      openModal('actionsModal');
    });
    $('btnOpenWildMagic').addEventListener('click', () => {
      openModal('wildMagicModal');
      ensureWildMagicLoaded();
    });
    $('btnRollWildMagic').addEventListener('click', () => rollWildMagic(null));
    $('btnLookupWildMagic').addEventListener('click', () => {
      const val = Math.floor(Number($('wildMagicManualInput').value));
      if (!val || val < 1 || val > 100) {
        showRollToast('Введите 1–100', 'Укажите число от 1 до 100', 'ERR', 'fumble');
        return;
      }
      rollWildMagic(val);
    });

    // HP Controls
    document.querySelectorAll('[data-hp-delta]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const delta = Number(btn.dataset.hpDelta);
        if (delta < 0) applyDamage(Math.abs(delta));
        else applyHeal(delta);
      });
    });

    const getCustomNum = () => {
      const input = $('hpCustomInput');
      const val = Number(input.value);
      if (!val || val <= 0) return 0;
      input.value = '';
      return val;
    };
    $('btnApplyDamage').addEventListener('click', () => applyDamage(getCustomNum()));
    $('btnApplyHeal').addEventListener('click', () => applyHeal(getCustomNum()));
    $('btnApplyTemp').addEventListener('click', () => applyTempHp(getCustomNum()));
    $('btnClearTemp').addEventListener('click', () => {
      state.tempHp = 0;
      commit('Временные хиты сброшены');
    });
    $('btnMaxModMinus').addEventListener('click', () => {
      const nextMax = Math.max(10, effectiveMaxHp() - 1);
      state.maxHpMod = nextMax - DATA.basics.baseMaxHp;
      state.hp = Math.min(state.hp, nextMax);
      commit(`Макс. хиты изменены: ${nextMax}`);
    });
    $('btnMaxModPlus').addEventListener('click', () => {
      state.maxHpMod += 1;
      commit(`Макс. хиты изменены: ${effectiveMaxHp()}`);
    });

    // Death Save Roll
    $('btnRollDeathSave').addEventListener('click', () => {
      const r = rollDie(20);
      if (r === 20) {
        state.hp = 1;
        state.deathSaves.successes = 0;
        state.deathSaves.failures = 0;
        showRollToast('Спасбросок от смерти: 20!', 'Крит! Вы приходите в сознание с 1 ХП.', '20', 'crit');
        commit('Спасбросок от смерти: 20 → 1 ХП!');
        return;
      }
      if (r === 1) {
        state.deathSaves.failures = Math.min(3, state.deathSaves.failures + 2);
        showRollToast('Спасбросок от смерти: 1!', 'Критический провал (+2 провала)', '1', 'fumble');
        commit('Спасбросок от смерти: 1 (+2 провала)');
        return;
      }
      if (r >= 10) {
        state.deathSaves.successes = Math.min(3, state.deathSaves.successes + 1);
        showRollToast('Спасбросок от смерти', 'Успех (10+)', r, 'crit');
        commit(`Спасбросок от смерти: ${r} (успех)`);
      } else {
        state.deathSaves.failures = Math.min(3, state.deathSaves.failures + 1);
        showRollToast('Спасбросок от смерти', 'Провал (<10)', r, 'fumble');
        commit(`Спасбросок от смерти: ${r} (провал)`);
      }
    });

    // Echo Actions
    $('btnToggleEcho').addEventListener('click', () => {
      state.echoActive = !state.echoActive;
      haptic('impact', 'medium');
      commit(state.echoActive ? 'Проявление эха: призвано' : 'Проявление эха: убрано');
    });
    $('btnEchoSwap').addEventListener('click', () => {
      if (!state.echoActive) {
        showRollToast('Эхо не призвано', 'Сначала призовите эхо бонусным действием', '—', 'fumble');
        return;
      }
      showRollToast('Обмен местами с Эхом', 'Потрачено бонусное действие и 15 фт. перемещения', '15 фт.');
      haptic('impact', 'light');
      commit('Телепортация на место Эха (−15 фт. перемещения)');
    });
    $('btnEchoInfo').addEventListener('click', () => {
      openDialog('Проявление эха (3 ур.)', `<p class="ability-desc" style="color:var(--text)">${DATA.echo.rules}</p>`);
    });

    // Hit Dice (roll & manual +/-) & Inspiration
    $('btnUseHd10').addEventListener('click', () => spendHitDie('d10', false));
    $('btnUseHd8').addEventListener('click', () => spendHitDie('d8', false));
    $('btnHd10Minus').addEventListener('click', () => {
      if (state.hitDice.d10 <= 0) return;
      state.hitDice.d10 -= 1;
      commit(`Кость к10 скорректирована: ${state.hitDice.d10}/${DATA.hitDice.d10.max}`, 'counters');
    });
    $('btnHd10Plus').addEventListener('click', () => {
      if (state.hitDice.d10 >= DATA.hitDice.d10.max) return;
      state.hitDice.d10 += 1;
      commit(`Кость к10 скорректирована: ${state.hitDice.d10}/${DATA.hitDice.d10.max}`, 'counters');
    });
    $('btnHd8Minus').addEventListener('click', () => {
      if (state.hitDice.d8 <= 0) return;
      state.hitDice.d8 -= 1;
      commit(`Кость к8 скорректирована: ${state.hitDice.d8}/${DATA.hitDice.d8.max}`, 'counters');
    });
    $('btnHd8Plus').addEventListener('click', () => {
      if (state.hitDice.d8 >= DATA.hitDice.d8.max) return;
      state.hitDice.d8 += 1;
      commit(`Кость к8 скорректирована: ${state.hitDice.d8}/${DATA.hitDice.d8.max}`, 'counters');
    });
    $('btnInspiration').addEventListener('click', () => {
      state.inspiration = !state.inspiration;
      haptic('selection');
      commit(state.inspiration ? 'Получено Героическое вдохновение' : 'Потрачено Героическое вдохновение', 'counters');
    });

    // Quick Combat Strip Action Buttons
    $('btnQcWind').addEventListener('click', () => $('btnUseSecondWind').click());
    $('btnQcSurge').addEventListener('click', () => $('btnUseActionSurge').click());

    // Custom Buff Dialog
    $('btnAddCustomBuff').addEventListener('click', () => {
      openDialog(
        'Добавить эффект / заметку',
        `
        <input type="text" id="customBuffInput" class="num-input" style="width:100%;margin-bottom:10px;" placeholder="Например: Слава королю (+8 врем. ХП)" />
        <button type="button" class="btn-action gold wide" id="btnSaveCustomBuff">Добавить</button>
        `
      );
      $('btnSaveCustomBuff').addEventListener('click', () => {
        const val = ($('customBuffInput').value || '').trim();
        if (!val) return;
        state.customBuffs.push({ id: `custom_${Date.now()}`, label: val });
        closeModal('dialogModal');
        commit(`Добавлен эффект: ${val}`);
      });
    });

    // Abilities Tab
    $('btnUseSecondWind').addEventListener('click', () => {
      if (state.resources.secondWind <= 0) {
        showRollToast('Второе дыхание потрачено', 'Восстановится после короткого отдыха', '0/1', 'fumble');
        return;
      }
      state.resources.secondWind = 0;
      const r = rollDie(10);
      const heal = r + 5;
      const prev = state.hp;
      state.hp = Math.min(effectiveMaxHp(), state.hp + heal);
      if (state.hp > 0) {
        state.deathSaves.successes = 0;
        state.deathSaves.failures = 0;
      }
      showRollToast('Второе дыхание', `1к10(${r}) + 5 = +${heal} ХП`, `+${heal}`, 'crit');
      haptic('notify', 'success');
      commit(`Второе дыхание: 1к10(${r})+5 = +${heal} ХП (${prev} → ${state.hp})`);
    });

    $('btnUseActionSurge').addEventListener('click', () => {
      if (state.resources.actionSurge <= 0) {
        showRollToast('Всплеск действий потрачен', 'Восстановится после короткого отдыха', '0/1', 'fumble');
        return;
      }
      state.resources.actionSurge = 0;
      showRollToast('Всплеск действий', 'Получено +1 действие в этот ход (не совмещать с Перегрузкой)', '+1');
      haptic('impact', 'medium');
      commit('Использован Всплеск действий');
    });

    document.querySelectorAll('[data-spend-trick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        spendTrickPoints(Number(btn.dataset.spendTrick), btn.dataset.trickName);
      });
    });

    document.querySelectorAll('[data-superiority]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const count = Number(btn.dataset.superiority);
        if (!spendTrickPoints(count, `Превосходство (${count}к4)`)) return;
        const r = rollDice(count, 4);
        showRollToast(`Превосходство (${count}к4)`, `Кубики: [${r.rolls.join(' + ')}]`, `+${r.sum}`, 'crit');
        addLog(`Превосходство (${count}к4): +${r.sum} [${r.rolls.join('+')}]`);
        persistState();
        renderLog();
      });
    });

    $('btnUseUnleash').addEventListener('click', () => {
      if (state.resources.unleashIncarnation <= 0) {
        showRollToast('Заряды закончились', 'Высвобождение инкарнации восстановится на долгом отдыхе', '0/2', 'fumble');
        return;
      }
      state.resources.unleashIncarnation -= 1;
      showRollToast('Высвобождение инкарнации', 'Совершите ещё 1 рукопашную атаку из клетки Эха', `${state.resources.unleashIncarnation}/2`);
      haptic('impact', 'medium');
      commit(`Высвобождение инкарнации (осталось ${state.resources.unleashIncarnation}/2)`);
    });

    $('btnRollOdds').addEventListener('click', () => executeOddsCard(null));
    $('btnRechargeOddsHd').addEventListener('click', () => {
      if (state.resources.neverTellOdds >= 1) {
        showRollToast('Уже заряжено', 'Способность готова к использованию (1/1)', '1/1');
        return;
      }
      if (state.hitDice.d8 > 0) spendHitDie('d8', true);
      else if (state.hitDice.d10 > 0) spendHitDie('d10', true);
      else showRollToast('Нет костей хитов', 'Не осталось доступных костей хитов для перезарядки', '0', 'fumble');
    });

    $('btnFlipCoin').addEventListener('click', () => {
      const r = rollDie(4);
      const isAdv = r <= 2;
      const text = isAdv ? `1к4 = ${r} → Преимущество!` : `1к4 = ${r} → Помеха!`;
      state.lastCoinFlip = text;
      showRollToast('Монета Экафлипа', isAdv ? 'Преимущество на следующую проверку навыка' : 'Помеха на следующую проверку навыка', r, isAdv ? 'crit' : 'fumble');
      haptic('impact', 'medium');
      commit(`Монета Экафлипа: ${text}`);
    });

    $('btnUseSprayCards').addEventListener('click', () => {
      if (state.resources.sprayOfCards <= 0) {
        showRollToast('Заряд потрачен', 'Разбрасывание карт восстанавливается на рассвете', '0/1', 'fumble');
        return;
      }
      state.resources.sprayOfCards = 0;
      const r = rollDice(3, 10);
      showRollToast(
        'Разбрасывание карт (Сл 15 ЛОВ)',
        `Конус 15 фт. Урон: [${r.rolls.join('+')}] силовым полем + ослепление (успех: половина)`,
        r.sum,
        'crit'
      );
      haptic('notify', 'success');
      commit(`Разбрасывание карт (Сл 15): 3к10 = ${r.sum} силовым полем`);
    });

    $('btnRollOracle').addEventListener('click', () => {
      const r = rollDie(20);
      state.oraclePortent = r;
      state.oraclePortentUsed = false;
      showRollToast('Колода оракула (10 мин. гадания)', 'Записан бросок к20 на 8 часов', r, r === 20 ? 'crit' : '');
      haptic('notify', 'success');
      commit(`Колода оракула: записан к20 = ${r}`);
    });

    $('btnUseOraclePortent').addEventListener('click', () => {
      if (state.oraclePortent === null || state.oraclePortentUsed) {
        showRollToast('Нет активного к20', 'Сначала бросьте к20 для Колоды оракула', '—', 'fumble');
        return;
      }
      state.oraclePortentUsed = true;
      showRollToast('Колода оракула (Реакция)', `Бросок к20 существа в 60 фт. заменён на ${state.oraclePortent}`, state.oraclePortent);
      haptic('impact', 'medium');
      commit(`Колода оракула: к20 (${state.oraclePortent}) применён реакцией`, 'counters');
    });

    $('btnSetOracleManual').addEventListener('click', () => {
      const val = Math.floor(Number($('oracleManualInput').value));
      if (!val || val < 1 || val > 20) {
        showRollToast('Некорректный к20', 'Введите число от 1 до 20', 'ERR', 'fumble');
        return;
      }
      $('oracleManualInput').value = '';
      state.oraclePortent = val;
      state.oraclePortentUsed = false;
      showRollToast('Колода оракула (вручную)', 'Записан результат к20 на 8 часов', val, val === 20 ? 'crit' : '');
      haptic('notify', 'success');
      commit(`Колода оракула: записан к20 = ${val} (вручную)`, 'counters');
    });

    $('btnUseDivination').addEventListener('click', () => {
      if (state.resources.oracleDivination > 0) {
        state.resources.oracleDivination = 0;
        showRollToast('Предсказание (4 круг)', 'Задайте Мастеру вопрос о событии в ближайшие 7 дней', '1/1');
        commit('Использовано «Предсказание» (Колода оракула)');
      } else {
        state.oracleRepeatCount += 1;
        const chance = state.oracleRepeatCount * 25;
        showRollToast('Повторное Предсказание', `Шанс случайного ответа Мастера: ${chance}%`, `${chance}%`, 'fumble');
        commit(`Повторное Предсказание (риск случайного ответа ${chance}%)`);
      }
    });

    $('btnAddOracleRepeat').addEventListener('click', () => {
      state.oracleRepeatCount += 1;
      commit(`Счётчик повторов Предсказания: ${state.oracleRepeatCount * 25}%`);
    });

    // Notes, Inventory Modal & GitHub Sync
    $('ghSyncStatus').addEventListener('click', () => {
      switchTab('sheet');
      const acc = $('ghSyncAccordion');
      if (acc) acc.open = true;
      setTimeout(() => {
        const card = $('ghCloudSettingsCard');
        if (card) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 60);
    });

    $('btnSaveGhToken').addEventListener('click', async () => {
      const tok = ($('ghTokenInput').value || '').trim();
      if (!tok) {
        showRollToast('Пустой токен', 'Вставьте GitHub токен в поле выше', 'ERR', 'fumble');
        return;
      }
      setGhStatus('busy', 'Проверка...');
      try {
        await GitHubStorage.verifyToken(tok);
        saveGhTokenValue(tok);
        setGhStatus('ok', 'Подключено');
        haptic('notify', 'success');
        showRollToast('GitHub подключён', 'Заметки, файлы и счётчики синхронизируются с веткой attachments', 'OK', 'crit');
        await syncNotesFromGitHub(false);
        await syncStateFromGitHub(false);
        renderNotes();
      } catch (err) {
        setGhStatus('err', 'Неверный токен');
        showRollToast('Ошибка проверки токена', err.message, 'ERR', 'fumble');
      }
    });
    $('btnSyncStateGh').addEventListener('click', () => syncStateFromGitHub(true));
    $('btnPullGhNotes').addEventListener('click', () => syncNotesFromGitHub(true));
    $('btnClearGhToken').addEventListener('click', () => {
      $('ghTokenInput').value = '';
      saveGhTokenValue('');
      setGhStatus('readonly', 'Только чтение');
      renderNotes();
      showRollToast('Токен удалён', 'Теперь синхронизация работает только на чтение с GitHub', 'OK');
    });

    // Add Inventory Item Modal (#5)
    $('btnOpenAddItem').addEventListener('click', () => {
      openModal('addItemModal');
      ensureCatalogLoaded();
    });
    document.querySelectorAll('[data-item-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.itemTab;
        document.querySelectorAll('[data-item-tab]').forEach((b) => b.classList.toggle('active', b === btn));
        $('itemTabCatalog').classList.toggle('hidden', tab !== 'catalog');
        $('itemTabManual').classList.toggle('hidden', tab !== 'manual');
      });
    });
    $('catalogSearchInput').addEventListener('input', renderCatalogResults);
    document.querySelectorAll('[data-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        catalogCatFilter = btn.dataset.cat;
        document.querySelectorAll('[data-cat]').forEach((b) => b.classList.toggle('active', b === btn));
        renderCatalogResults();
      });
    });
    $('btnAddManualItem').addEventListener('click', () => {
      const name = ($('manualItemName').value || '').trim();
      if (!name) {
        showRollToast('Укажите название', 'Введите название предмета', 'ERR', 'fumble');
        return;
      }
      const qty = Math.max(1, Number($('manualItemQty').value) || 1);
      const cat = $('manualItemCat').value || 'Снаряжение';
      const sub = ($('manualItemSub').value || '').trim();
      const attuned = $('manualItemAttuned').checked;

      addItemToInventory({ name, qty, cat, sub, attuned });
      $('manualItemName').value = '';
      $('manualItemQty').value = '1';
      $('manualItemSub').value = '';
      $('manualItemAttuned').checked = false;
      closeModal('addItemModal');
    });

    // Notes Sub-tabs & Book of Bets (#A24-2+A23-1)
    document.querySelectorAll('[data-notes-sub]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeNotesSubTab = btn.dataset.notesSub;
        document.querySelectorAll('[data-notes-sub]').forEach((b) => b.classList.toggle('active', b === btn));
        $('notesSubPanel').classList.toggle('hidden', activeNotesSubTab !== 'notes');
        $('betsSubPanel').classList.toggle('hidden', activeNotesSubTab !== 'bets');
        haptic('selection');
      });
    });

    $('btnAddBet').addEventListener('click', () => {
      const opponent = ($('betOpponentInput').value || '').trim();
      const desc = ($('betDescInput').value || '').trim();
      const stake = ($('betStakeInput').value || '').trim();
      const gold = Math.max(0, Math.floor(Number($('betGoldInput').value) || 0));

      if (!opponent && !desc) {
        showRollToast('Пустое пари', 'Укажите с кем или на что спорим', 'ERR', 'fumble');
        return;
      }

      if (!Array.isArray(state.bets)) state.bets = [];
      state.bets.unshift({
        id: `bet_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        opponent: opponent || 'Без имени',
        desc: desc || 'Спор без описания',
        stake,
        gold,
        goldSettled: false,
        status: 'open',
        createdAt: Date.now(),
      });

      $('betOpponentInput').value = '';
      $('betDescInput').value = '';
      $('betStakeInput').value = '';
      $('betGoldInput').value = '';
      haptic('notify', 'success');
      showRollToast('Пари заключено!', `${opponent || 'Спор'}${gold ? ` (${gold} зм)` : ''}`, 'НА КОН', 'crit');
      commit(`Пари: ${opponent || 'Спор'} — ${desc}`, 'bets');
    });

    document.querySelectorAll('[data-bet-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        betFilterStatus = btn.dataset.betFilter;
        document.querySelectorAll('[data-bet-filter]').forEach((b) => b.classList.toggle('active', b === btn));
        renderBets();
      });
    });

    $('btnAttachFiles').addEventListener('click', () => $('noteFilesInput').click());
    $('noteFilesInput').addEventListener('change', (e) => {
      const chosen = Array.from(e.target.files || []);
      for (const f of chosen) pendingFiles.push(f);
      e.target.value = '';
      renderPendingFiles();
    });
    $('btnSaveNote').addEventListener('click', saveCurrentNote);
    $('btnCancelNoteEdit').addEventListener('click', resetNoteForm);
    $('notesSearchInput').addEventListener('input', renderNotes);
    document.querySelectorAll('[data-note-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        noteFilterTag = btn.dataset.noteFilter;
        document.querySelectorAll('[data-note-filter]').forEach((b) => b.classList.toggle('active', b === btn));
        renderNotes();
      });
    });
    $('btnClearLog').addEventListener('click', () => {
      state.log = [];
      persistState();
      renderLog();
    });

    // Rest Modal Actions
    $('btnRestHd10').addEventListener('click', () => spendHitDie('d10', false));
    $('btnRestHd8').addEventListener('click', () => spendHitDie('d8', false));

    $('btnConfirmShortRest').addEventListener('click', () => {
      state.resources.secondWind = DATA.resources.secondWind.max;
      state.resources.actionSurge = DATA.resources.actionSurge.max;
      state.resources.trickPoints = DATA.resources.trickPoints.max;

      const wantRecharge = $('chkRechargeOdds').checked;
      let extra = '';
      if (wantRecharge && state.resources.neverTellOdds === 0) {
        if (state.hitDice.d8 > 0) {
          state.hitDice.d8 -= 1;
          state.resources.neverTellOdds = 1;
          extra = ' + «Шансы» (за к8)';
        } else if (state.hitDice.d10 > 0) {
          state.hitDice.d10 -= 1;
          state.resources.neverTellOdds = 1;
          extra = ' + «Шансы» (за к10)';
        }
      }
      $('chkRechargeOdds').checked = false;
      closeModal('restModal');
      haptic('notify', 'success');
      showRollToast('Короткий отдых завершён', `Восстановлены Второе дыхание, Всплеск, Трюки${extra}`, 'OK', 'crit');
      commit(`Короткий отдых: ресурсы восстановлены${extra}`);
    });

    $('btnConfirmLongRest').addEventListener('click', () => {
      state.hp = effectiveMaxHp();
      state.deathSaves.successes = 0;
      state.deathSaves.failures = 0;
      state.exhaustion = Math.max(0, state.exhaustion - 1);

      // Restore half total Hit Dice (6 / 2 = 3): prefer d10 first, then d8
      let toRestore = 3;
      const addD10 = Math.min(toRestore, DATA.hitDice.d10.max - state.hitDice.d10);
      state.hitDice.d10 += addD10;
      toRestore -= addD10;
      const addD8 = Math.min(toRestore, DATA.hitDice.d8.max - state.hitDice.d8);
      state.hitDice.d8 += addD8;

      state.resources.secondWind = DATA.resources.secondWind.max;
      state.resources.actionSurge = DATA.resources.actionSurge.max;
      state.resources.trickPoints = DATA.resources.trickPoints.max;
      state.resources.unleashIncarnation = DATA.resources.unleashIncarnation.max;
      state.resources.neverTellOdds = DATA.resources.neverTellOdds.max;
      state.oracleRepeatCount = 0;

      const withDawn = $('chkLongRestDawn').checked;
      if (withDawn) {
        state.resources.sprayOfCards = DATA.resources.sprayOfCards.max;
        state.resources.oracleDivination = DATA.resources.oracleDivination.max;
      }

      closeModal('restModal');
      haptic('notify', 'success');
      showRollToast('Долгий отдых завершён', 'Не забудьте погадать на Колоде оракула (10 мин., к20)', `${state.hp} ХП`, 'crit');
      commit(`Долгий отдых завершён${withDawn ? ' (+ рассвет)' : ''}`);
    });

    $('btnConfirmDawn').addEventListener('click', () => {
      state.resources.sprayOfCards = DATA.resources.sprayOfCards.max;
      state.resources.oracleDivination = DATA.resources.oracleDivination.max;
      closeModal('restModal');
      haptic('notify', 'success');
      showRollToast('Наступил рассвет', 'Восстановлены Разбрасывание карт и Предсказание', '1/1', 'crit');
      commit('Рассвет: заряды колод восстановлены');
    });

    // Export / Import / Reset
    $('btnExportState').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'ecaflip-state.json';
      a.click();
      URL.revokeObjectURL(url);
    });

    $('btnImportState').addEventListener('click', () => $('importFileInput').click());
    $('importFileInput').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          state = mergeLoadedState(JSON.parse(String(reader.result)));
          commit('Импортировано сохранение JSON');
          showRollToast('Импорт выполнен', 'Состояние персонажа загружено', 'OK', 'crit');
        } catch {
          showRollToast('Ошибка импорта', 'Некорректный JSON-файл', 'ERR', 'fumble');
        }
      };
      reader.readAsText(file);
      e.target.value = '';
    });

    $('btnResetAll').addEventListener('click', () => {
      openDialog(
        'Сбросить лист?',
        `
        <p class="ability-desc" style="color:var(--text)">Все текущие хиты, заряды, монеты и журнал вернутся к исходным значениям из PDF.</p>
        <button type="button" class="btn-action danger wide" id="btnConfirmReset">Да, сбросить</button>
        `
      );
      $('btnConfirmReset').addEventListener('click', () => {
        state = createDefaultState();
        closeModal('dialogModal');
        commit('Лист сброшен к значениям из PDF');
      });
    });
  }

  function initTelegram() {
    if (!tg) return;
    try {
      tg.ready();
      tg.expand();
      if (tg.disableVerticalSwipes) tg.disableVerticalSwipes();
      if (tg.enableClosingConfirmation) tg.enableClosingConfirmation();
      if (tg.setHeaderColor) tg.setHeaderColor('#0d0c12');
      if (tg.setBackgroundColor) tg.setBackgroundColor('#0d0c12');
    } catch {}
  }

  initTelegram();
  initWakeLock();
  bindEvents();
  loadInitialState();
  loadGhToken();
  render();
  refreshFilesCache();
  syncNotesFromGitHub(false);
  syncStateFromGitHub(false);
})();
