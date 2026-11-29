'use strict';

// Compartilha as planilhas importadas entre a Análise diária de técnicos (index.html), o
// Report Backlog (backlog.html) e o Report de fila (fila.html) na mesma aba do navegador:
// quem importa grava, quem abre em seguida carrega. Nada sai do navegador.
// Com outra chave, guarda uma planilha só de algumas páginas (ex.: NÃO AGENDADAS ao apertar F5).
//
// O arquivo fica no IndexedDB (sem o limite de ~5 MB do sessionStorage, que as extrações
// grandes do TOA estouravam), numa chave própria desta aba: o id da aba fica no
// sessionStorage, então cada aba continua com as suas planilhas, como antes. Registros com
// mais de 24 h são apagados ao abrir a página. Sem IndexedDB, usa o sessionStorage.
const SHARED_FILE_KEY = 'reportFilaTec.planilha';
const SHARED_DB_NAME = 'reportFilaTec';
const SHARED_DB_STORE = 'planilhas';
const SHARED_TAB_KEY = 'reportFilaTec.aba';
const SHARED_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function sharedTabId() {
  try {
    let id = sessionStorage.getItem(SHARED_TAB_KEY);
    if (!id) {
      id = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      sessionStorage.setItem(SHARED_TAB_KEY, id);
    }
    return id;
  } catch {
    return 'sem-sessao';
  }
}

let sharedDbPromise = null;
function openSharedDb() {
  if (!sharedDbPromise) {
    sharedDbPromise = new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error('IndexedDB indisponível'));
      const request = indexedDB.open(SHARED_DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(SHARED_DB_STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    sharedDbPromise.catch(() => { sharedDbPromise = null; });
  }
  return sharedDbPromise;
}

async function sharedDbRun(mode, action) {
  const db = await openSharedDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(SHARED_DB_STORE, mode);
    const request = action(transaction.objectStore(SHARED_DB_STORE));
    transaction.oncomplete = () => resolve(request?.result);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

const sharedRecordKey = (key) => `${sharedTabId()}:${key}`;

// Gravações em andamento: um link para outra página espera elas terminarem (ver abaixo).
const pendingSharedSaves = new Set();

function saveSharedFile(file, key = SHARED_FILE_KEY) {
  const save = (async () => {
    try {
      const blob = new Blob([await file.arrayBuffer()], { type: file.type || '' });
      await sharedDbRun('readwrite', (store) => store.put({ name: file.name, type: file.type || '', blob, savedAt: Date.now() }, sharedRecordKey(key)));
      try { sessionStorage.removeItem(key); } catch {}
    } catch {
      saveSharedFileInSession(file, key);
    }
  })();
  pendingSharedSaves.add(save);
  save.finally(() => pendingSharedSaves.delete(save));
  return save;
}

// Retorna uma Promise com o File guardado (ou null).
async function loadSharedFile(key = SHARED_FILE_KEY) {
  try {
    const stored = await sharedDbRun('readonly', (store) => store.get(sharedRecordKey(key)));
    if (stored?.blob) return new File([stored.blob], stored.name, { type: stored.type || '' });
  } catch {
    // Sem IndexedDB: tenta o sessionStorage.
  }
  return loadSharedFileFromSession(key);
}

function clearSharedFile(key = SHARED_FILE_KEY) {
  try { sessionStorage.removeItem(key); } catch {}
  return sharedDbRun('readwrite', (store) => store.delete(sharedRecordKey(key))).catch(() => {});
}

// Reserva: o formato antigo, no sessionStorage (até ~5 MB).
async function saveSharedFileInSession(file, key) {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    sessionStorage.setItem(key, JSON.stringify({ name: file.name, type: file.type, data: btoa(binary) }));
  } catch {
    // Arquivo grande demais para o armazenamento ou sem acesso: a outra página pede o upload.
    try { sessionStorage.removeItem(key); } catch {}
  }
}

function loadSharedFileFromSession(key) {
  try {
    const stored = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (!stored?.data) return null;
    const bytes = Uint8Array.from(atob(stored.data), (char) => char.charCodeAt(0));
    return new File([bytes], stored.name, { type: stored.type || '' });
  } catch {
    return null;
  }
}

// Apaga planilhas antigas (abas fechadas há mais de 24 h).
sharedDbRun('readwrite', (store) => {
  const cursorRequest = store.openCursor();
  cursorRequest.onsuccess = () => {
    const cursor = cursorRequest.result;
    if (!cursor) return;
    if (!(Date.now() - (cursor.value?.savedAt || 0) < SHARED_MAX_AGE_MS)) cursor.delete();
    cursor.continue();
  };
  return null;
}).catch(() => {});

// Clicar num link para outra página logo depois de importar: espera a planilha terminar de
// ser gravada antes de sair, para ela chegar na outra página.
document.addEventListener('click', (event) => {
  if (!pendingSharedSaves.size || event.defaultPrevented || event.button !== 0) return;
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  const link = event.target.closest?.('a[href]');
  if (!link || link.target || !/^[\w-]+\.html(?:[?#].*)?$/.test(link.getAttribute('href'))) return;
  event.preventDefault();
  Promise.allSettled([...pendingSharedSaves]).then(() => { location.href = link.href; });
});
