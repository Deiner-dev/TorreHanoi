'use strict';

// Un color vivo distinto por tamaño de ficha (índice = tamaño - 1).
const COLORS = ['#ff3b5c', '#ff8a00', '#ffd600', '#2ee66b', '#00d4ff', '#3d7bff', '#a64dff', '#ff4fd8'];
const TOWER_NAMES = ['Origen', 'Auxiliar', 'Meta'];
const GOAL_TOWER = 2; // La torre de la derecha es la meta.
const DEFAULT_HINT = 'Arrastra la ficha de arriba o tócala para seleccionarla.';

const els = {
  board: document.getElementById('board'),
  towers: Array.from(document.querySelectorAll('.tower')),
  name: document.getElementById('player-name'),
  select: document.getElementById('disk-count'),
  reset: document.getElementById('reset-btn'),
  moves: document.getElementById('moves'),
  min: document.getElementById('min-moves'),
  timer: document.getElementById('timer'),
  hint: document.getElementById('hint'),
  modal: document.getElementById('modal'),
  modalTitle: document.getElementById('modal-title'),
  modalMessage: document.getElementById('modal-message'),
  modalStats: document.getElementById('modal-stats'),
  playAgain: document.getElementById('play-again'),
  closeModal: document.getElementById('close-modal'),
  confetti: document.getElementById('confetti'),
  saveForm: document.getElementById('save-form'),
  saveName: document.getElementById('save-name'),
  saveStatus: document.getElementById('save-status'),
  rankingDisks: document.getElementById('ranking-disks'),
  rankingBody: document.getElementById('ranking-body'),
  rankingStatus: document.getElementById('ranking-status'),
  rankingRefresh: document.getElementById('ranking-refresh'),
};

// ---------- Puntajes ----------
// En Netlify (producción) el navegador solo llama a /api/puntajes (netlify/functions/puntajes.mjs).
// El token está en las variables de entorno TURSO_AUTH_TOKEN / TURSO_DATABASE_URL del servidor
// y nunca llega al navegador.
// En local (archivo abierto o localhost) se usa script/config.js para conectarse directo a Turso.
// Ese archivo está en .gitignore, así que nunca llega a GitHub ni a Netlify.
const API_URL = '/api/puntajes';
const RANKING_LIMIT = 10;
const IS_LOCAL =
  location.protocol === 'file:' || ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);

// Carga script/config.js solo en local (en Netlify ni siquiera se pide).
function loadLocalConfig() {
  if (!IS_LOCAL) return Promise.resolve();
  return new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = 'script/config.js';
    script.onload = resolve;
    script.onerror = resolve; // Sin config.js local se usa el servidor.
    document.head.appendChild(script);
  });
}

const Scores = (() => {
  let direct = null; // { url, token } solo en modo local.

  function init() {
    const cfg = window.TURSO_CONFIG;
    if (IS_LOCAL && cfg?.url && cfg?.authToken) {
      direct = {
        url: cfg.url.trim().replace(/^libsql:\/\//, 'https://').replace(/\/+$/, ''),
        token: cfg.authToken.trim(),
      };
    }
    delete window.TURSO_CONFIG; // No dejarlo accesible como variable global.
  }

  const toValue = (v) => {
    if (v === null || v === undefined) return { type: 'null' };
    if (Number.isInteger(v)) return { type: 'integer', value: String(v) };
    if (typeof v === 'number') return { type: 'float', value: v };
    return { type: 'text', value: String(v) };
  };

  const fromValue = (cell) => {
    if (cell.type === 'null') return null;
    if (cell.type === 'integer') return Number(cell.value);
    return cell.value;
  };

  // Conexión directa a Turso (solo local).
  async function execute(sql, args = []) {
    const res = await fetch(`${direct.url}/v2/pipeline`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${direct.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requests: [{ type: 'execute', stmt: { sql, args: args.map(toValue) } }, { type: 'close' }],
      }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const first = (await res.json()).results[0];
    if (first.type !== 'ok') throw new Error(first.error?.message || 'Error en la base de datos');

    const result = first.response.result;
    const cols = result.cols.map((c) => c.name);
    return {
      rows: result.rows.map((row) => Object.fromEntries(row.map((cell, i) => [cols[i], fromValue(cell)]))),
      lastInsertRowid: result.last_insert_rowid === null ? null : Number(result.last_insert_rowid),
    };
  }

  // Llamada a la API del servidor (Netlify Function).
  async function api(method, { query, body } = {}) {
    const url = query ? `${API_URL}?${new URLSearchParams(query)}` : API_URL;
    const res = await fetch(url, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });

    let data = null;
    try {
      data = await res.json();
    } catch {
      // Respuesta sin JSON (por ejemplo, no hay servidor con la función).
    }
    if (!res.ok || !data) throw new Error(data?.error || `HTTP ${res.status}`);
    return data;
  }

  // Devuelve [{ id, nombre, movimientos, ms, fecha }], de mejor a peor.
  async function ranking(discos) {
    if (!direct) return (await api('GET', { query: { discos } })).ranking;

    const { rows } = await execute(
      `SELECT id, nombre_usuario, movimientos, minutos, fecha_registro FROM puntajes
       WHERE discos = ?
       ORDER BY movimientos ASC, minutos ASC, id ASC
       LIMIT ?`,
      [discos, RANKING_LIMIT],
    );
    return rows.map((r) => ({
      id: r.id,
      nombre: r.nombre_usuario,
      movimientos: r.movimientos,
      ms: Math.round(Number(r.minutos) * 60000),
      fecha: r.fecha_registro,
    }));
  }

  // Guarda un puntaje y devuelve { id, posicion }.
  async function save({ nombre, discos, movimientos, ms }) {
    if (!direct) return api('POST', { body: { nombre, discos, movimientos, ms } });

    const minutos = ms / 60000;
    const { lastInsertRowid } = await execute(
      'INSERT INTO puntajes (nombre_usuario, discos, minutos, movimientos) VALUES (?, ?, ?, ?)',
      [nombre, discos, minutos, movimientos],
    );
    // Posición = puntajes mejores (menos movimientos, o mismos movimientos y menos tiempo) + 1.
    const { rows } = await execute(
      `SELECT COUNT(*) AS mejores FROM puntajes
       WHERE discos = ? AND (movimientos < ? OR (movimientos = ? AND minutos < ?))`,
      [discos, movimientos, movimientos, minutos],
    );
    return { id: lastInsertRowid, posicion: rows[0].mejores + 1 };
  }

  return { init, ranking, save };
})();

// Cada torre es un arreglo de tamaños de abajo hacia arriba (n = la más grande).
const state = {
  n: 3,
  towers: [[], [], []],
  moves: 0,
  selected: null,
  startTime: null,
  elapsed: 0,
  timerId: null,
  finished: false,
};

const drag = { pending: false, active: false, from: null, el: null, startX: 0, startY: 0, pointerId: null };

let invalidTimeout = null;

// ---------- Utilidades ----------
const minMoves = (n) => 2 ** n - 1;

function formatTime(ms) {
  const total = Math.floor(ms / 1000);
  const m = String(Math.floor(total / 60)).padStart(2, '0');
  const s = String(total % 60).padStart(2, '0');
  return `${m}:${s}`;
}

// Tiempo con milisegundos (mm:ss.mmm), usado en el ranking y al ganar.
function formatTimeMs(ms) {
  const rounded = Math.round(ms);
  return `${formatTime(rounded)}.${String(rounded % 1000).padStart(3, '0')}`;
}

function topOf(i) {
  const stack = state.towers[i];
  return stack[stack.length - 1];
}

// ---------- Nombre del jugador ----------
const NAME_KEY = 'torreHanoi.playerName';

function playerName() {
  return els.name.value.trim();
}

function loadPlayerName() {
  try {
    els.name.value = localStorage.getItem(NAME_KEY) || '';
  } catch {
    // Almacenamiento no disponible (modo privado, etc.): el juego funciona igual.
  }
}

function savePlayerName() {
  try {
    localStorage.setItem(NAME_KEY, playerName());
  } catch {
    // Ignorar.
  }
}

function setHint(text, isError = false) {
  els.hint.textContent = text;
  els.hint.classList.toggle('error', isError);
}

// ---------- Juego ----------
function resetGame() {
  stopTimer();
  cancelDrag();
  hideModal();

  state.n = Number(els.select.value);
  state.towers = [[], [], []];
  for (let size = state.n; size >= 1; size--) state.towers[0].push(size);
  state.moves = 0;
  state.selected = null;
  state.startTime = null;
  state.elapsed = 0;
  state.finished = false;

  els.min.textContent = minMoves(state.n);
  updateStats();
  setHint(DEFAULT_HINT);
  render();

  if (rankingShownFor !== state.n) loadRanking();
}

function canMove(from, to) {
  if (!state.towers[from].length) return false;
  return !state.towers[to].length || topOf(to) > topOf(from);
}

function tryMove(from, to) {
  state.selected = null;

  if (from === to || !state.towers[from].length) {
    setHint(DEFAULT_HINT);
    render();
    return;
  }

  if (!canMove(from, to)) {
    flashInvalid(to);
    setHint('¡Ups! No puedes poner una ficha grande sobre una más pequeña.', true);
    render();
    return;
  }

  state.towers[to].push(state.towers[from].pop());
  state.moves++;
  if (state.moves === 1) startTimer(); // El tiempo inicia con el primer movimiento.

  updateStats();
  setHint(DEFAULT_HINT);
  render();

  if (state.towers[GOAL_TOWER].length === state.n) win();
}

function selectTower(i) {
  if (!state.towers[i].length) {
    setHint('Esa torre está vacía. Elige una torre con fichas.', true);
    return;
  }
  state.selected = i;
  setHint('Ahora toca la torre a donde quieres moverla.');
  render();
}

function activateTower(i) {
  if (state.finished) return;
  if (state.selected !== null) tryMove(state.selected, i);
  else selectTower(i);
}

function flashInvalid(i) {
  const tower = els.towers[i];
  tower.classList.remove('invalid');
  void tower.offsetWidth; // Reinicia la animación.
  tower.classList.add('invalid');
  clearTimeout(invalidTimeout);
  invalidTimeout = setTimeout(() => tower.classList.remove('invalid'), 450);
}

// ---------- Tiempo y estadísticas ----------
function startTimer() {
  state.startTime = performance.now();
  state.timerId = setInterval(() => {
    state.elapsed = performance.now() - state.startTime;
    els.timer.textContent = formatTime(state.elapsed);
  }, 200);
}

function stopTimer() {
  if (state.timerId !== null) {
    clearInterval(state.timerId);
    state.timerId = null;
  }
  if (state.startTime !== null) state.elapsed = performance.now() - state.startTime;
}

function updateStats() {
  els.moves.textContent = state.moves;
  els.timer.textContent = formatTime(state.elapsed);
}

// ---------- Dibujo ----------
function diskHeight() {
  const available = els.towers[0].querySelector('.rod-area').clientHeight;
  return Math.max(14, Math.min(38, Math.floor((available * 0.86) / state.n)));
}

function diskWidth(size) {
  const ratio = state.n === 1 ? 1 : (size - 1) / (state.n - 1);
  return 28 + ratio * 66; // porcentaje del ancho de la torre
}

function render() {
  const h = diskHeight();

  state.towers.forEach((stack, i) => {
    const container = els.towers[i].querySelector('.disks');
    container.replaceChildren();

    stack.forEach((size, pos) => {
      const disk = document.createElement('div');
      disk.className = 'disk';
      disk.textContent = size;
      disk.style.setProperty('--disk-color', COLORS[size - 1]);
      disk.style.width = `${diskWidth(size)}%`;
      disk.style.height = `${h}px`;
      disk.style.fontSize = `${Math.round(h * 0.5)}px`;
      if (state.selected === i && pos === stack.length - 1) disk.classList.add('selected');
      container.appendChild(disk);
    });

    els.towers[i].setAttribute('aria-label', `${TOWER_NAMES[i]}: ${stack.length} fichas`);
  });

  els.board.classList.toggle('has-selection', state.selected !== null);
}

// ---------- Arrastrar y soltar / tocar ----------
function towerIndexFromTarget(target) {
  const tower = target.closest('.tower');
  return tower ? Number(tower.dataset.index) : null;
}

function towerIndexAtX(x) {
  const board = els.board.getBoundingClientRect();
  if (x < board.left || x > board.right) return null;
  let best = null;
  let bestDist = Infinity;
  els.towers.forEach((tower, i) => {
    const r = tower.getBoundingClientRect();
    const dist = Math.abs(x - (r.left + r.width / 2));
    if (dist < bestDist) {
      bestDist = dist;
      best = i;
    }
  });
  return best;
}

function highlightDropTarget(index) {
  els.towers.forEach((t, i) => t.classList.toggle('drop-target', i === index));
}

function onPointerDown(e) {
  if (state.finished || (e.pointerType === 'mouse' && e.button !== 0)) return;
  const i = towerIndexFromTarget(e.target);
  if (i === null) return;
  e.preventDefault();

  // Ya hay una ficha seleccionada: este toque elige el destino.
  if (state.selected !== null) {
    tryMove(state.selected, i);
    return;
  }

  if (!state.towers[i].length) {
    setHint('Esa torre está vacía. Elige una torre con fichas.', true);
    return;
  }

  drag.pending = true;
  drag.active = false;
  drag.from = i;
  drag.el = els.towers[i].querySelector('.disks').lastElementChild;
  drag.startX = e.clientX;
  drag.startY = e.clientY;
  drag.pointerId = e.pointerId;
}

function onPointerMove(e) {
  if (!drag.pending || e.pointerId !== drag.pointerId) return;
  const dx = e.clientX - drag.startX;
  const dy = e.clientY - drag.startY;

  if (!drag.active) {
    if (Math.hypot(dx, dy) < 6) return;
    drag.active = true;
    drag.el.classList.add('dragging');
  }

  drag.el.style.transform = `translate(${dx}px, ${dy}px)`;
  highlightDropTarget(towerIndexAtX(e.clientX));
}

function onPointerUp(e) {
  if (!drag.pending || e.pointerId !== drag.pointerId) return;
  const from = drag.from;
  const wasDragging = drag.active;
  const target = wasDragging ? towerIndexAtX(e.clientX) : null;
  cancelDrag();

  if (!wasDragging) {
    selectTower(from); // Fue un toque: seleccionar.
  } else if (target === null) {
    render();
  } else {
    tryMove(from, target);
  }
}

function cancelDrag() {
  if (drag.el) {
    drag.el.classList.remove('dragging');
    drag.el.style.transform = '';
  }
  highlightDropTarget(null);
  drag.pending = false;
  drag.active = false;
  drag.from = null;
  drag.el = null;
  drag.pointerId = null;
}

// ---------- Victoria ----------
function win() {
  state.finished = true;
  stopTimer();
  updateStats();

  const min = minMoves(state.n);
  const extra = state.moves - min;
  const name = playerName();
  const congrats = name ? `¡Felicidades, ${name}!` : '¡Felicidades!';

  if (extra === 0) {
    els.modalTitle.textContent = `${congrats} 🏆`;
    els.modalMessage.textContent =
      `¡Perfecto! Resolviste la torre de ${state.n} fichas con el mínimo de movimientos posible. ¡Eres un maestro!`;
  } else {
    const word = extra === 1 ? 'movimiento' : 'movimientos';
    els.modalTitle.textContent = `${congrats} 🎉`;
    els.modalMessage.textContent =
      `¡Completaste la torre de ${state.n} fichas! Usaste ${extra} ${word} de más. ` +
      `¡Ánimo, tú puedes lograrlo en solo ${min} movimientos! Inténtalo de nuevo.`;
  }

  els.modalStats.innerHTML = '';
  [
    ...(name ? [`Jugador: ${name}`] : []),
    `Movimientos: ${state.moves}`,
    `Mínimo: ${min}`,
    `Tiempo: ${formatTimeMs(state.elapsed)}`,
  ].forEach((text) => {
    const span = document.createElement('span');
    span.textContent = text;
    els.modalStats.appendChild(span);
  });

  // Se guarda una copia del resultado: si el jugador reinicia, no cambia lo que se va a guardar.
  lastResult = {
    discos: state.n,
    movimientos: state.moves,
    ms: Math.max(1, Math.round(state.elapsed)),
    saved: false,
    saving: false,
  };

  showModal();
  launchConfetti();
  prepareSave(name);
}

function showModal() {
  els.modal.hidden = false;
  els.playAgain.focus();
}

// ---------- Ranking en pantalla ----------
let lastResult = null;
let rankingShownFor = null;
let rankingRequest = 0;
let highlightId = null;

function setSaveStatus(text, kind = '') {
  els.saveStatus.textContent = text;
  els.saveStatus.className = `save-status ${kind}`.trim();
}

function setRankingStatus(text, isError = false) {
  els.rankingStatus.textContent = text;
  els.rankingStatus.classList.toggle('error', isError);
}

function prepareSave(name) {
  els.saveForm.hidden = true;

  if (name) {
    saveScore(name);
  } else {
    setSaveStatus('Escribe tu nombre para guardar tu puntaje en el ranking.');
    els.saveName.value = '';
    els.saveForm.hidden = false;
    els.saveName.focus();
  }
}

async function saveScore(name) {
  const result = lastResult;
  if (!result || result.saved || result.saving) return;

  result.saving = true;
  els.saveForm.hidden = true;
  setSaveStatus('Guardando puntaje…');

  try {
    const { id, posicion } = await Scores.save({
      nombre: name,
      discos: result.discos,
      movimientos: result.movimientos,
      ms: result.ms,
    });
    result.saved = true;
    highlightId = id;

    if (lastResult === result) {
      setSaveStatus(`✓ Puntaje guardado. Quedaste en la posición #${posicion} del ranking de ${result.discos} fichas.`, 'ok');
    }
  } catch (err) {
    console.error(err);
    if (lastResult === result && !result.saved) {
      setSaveStatus('No se pudo guardar el puntaje. Revisa tu conexión e inténtalo de nuevo.', 'error');
      els.saveName.value = name;
      els.saveForm.hidden = false;
    }
  } finally {
    result.saving = false;
    if (result.saved && result.discos === state.n) loadRanking();
  }
}

async function loadRanking() {
  const discos = state.n;
  rankingShownFor = discos;
  els.rankingDisks.textContent = discos;

  const request = ++rankingRequest;
  setRankingStatus('Cargando ranking…');

  try {
    const rows = await Scores.ranking(discos);
    if (request !== rankingRequest) return; // Llegó una respuesta vieja (cambió la cantidad de fichas).

    renderRanking(rows, discos);
    setRankingStatus(rows.length ? '' : `Aún no hay puntajes con ${discos} fichas. ¡Sé el primero!`);
  } catch (err) {
    if (request !== rankingRequest) return;
    console.error(err);
    els.rankingBody.replaceChildren();
    setRankingStatus('No se pudo cargar el ranking. Revisa tu conexión.', true);
  }
}

function formatDate(value) {
  if (!value) return '';
  const date = new Date(`${String(value).replace(' ', 'T')}Z`); // Turso guarda la fecha en UTC.
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString('es');
}

function renderRanking(rows, discos) {
  const min = minMoves(discos);
  const medals = ['🥇', '🥈', '🥉'];

  els.rankingBody.replaceChildren(
    ...rows.map((row, i) => {
      const tr = document.createElement('tr');
      if (i < 3) tr.classList.add(`place-${i + 1}`);
      if (row.id === highlightId) tr.classList.add('mine');

      const cells = [
        medals[i] || String(i + 1),
        row.nombre,
        String(row.movimientos),
        formatTimeMs(row.ms),
        formatDate(row.fecha),
      ];
      cells.forEach((text, c) => {
        const td = document.createElement('td');
        td.textContent = text;
        if (c === 1) {
          td.className = 'name';
          td.title = text;
        }
        if (c === 2 && row.movimientos === min) {
          td.classList.add('perfect');
          td.title = 'Mínimo de movimientos';
          td.textContent = `${text} ★`;
        }
        tr.appendChild(td);
      });
      return tr;
    }),
  );
}

function hideModal() {
  els.modal.hidden = true;
  els.confetti.replaceChildren();
}

function launchConfetti() {
  els.confetti.replaceChildren();
  for (let k = 0; k < 90; k++) {
    const piece = document.createElement('span');
    piece.style.left = `${Math.random() * 100}%`;
    piece.style.background = COLORS[k % COLORS.length];
    piece.style.animationDuration = `${2.2 + Math.random() * 2}s`;
    piece.style.animationDelay = `${Math.random() * 0.8}s`;
    piece.style.transform = `rotate(${Math.random() * 360}deg)`;
    els.confetti.appendChild(piece);
  }
}

// ---------- Eventos ----------
els.board.addEventListener('pointerdown', onPointerDown);
window.addEventListener('pointermove', onPointerMove);
window.addEventListener('pointerup', onPointerUp);
window.addEventListener('pointercancel', () => {
  cancelDrag();
  render();
});

els.towers.forEach((tower, i) => {
  tower.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      activateTower(i);
    }
  });
});

document.addEventListener('keydown', (e) => {
  if (!els.modal.hidden) {
    if (e.key === 'Escape') hideModal();
    return;
  }
  if (e.target.matches('select, input, button')) return;
  if (['1', '2', '3'].includes(e.key)) activateTower(Number(e.key) - 1);
  if (e.key === 'Escape' && state.selected !== null) {
    state.selected = null;
    setHint(DEFAULT_HINT);
    render();
  }
});

els.name.addEventListener('input', savePlayerName);
els.name.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') els.name.blur();
});
els.saveForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const name = els.saveName.value.trim();
  if (!name) {
    setSaveStatus('Escribe un nombre (de 1 a 30 caracteres).', 'error');
    els.saveName.focus();
    return;
  }
  els.name.value = name;
  savePlayerName();
  saveScore(name);
});
els.rankingRefresh.addEventListener('click', loadRanking);
els.select.addEventListener('change', resetGame);
els.reset.addEventListener('click', resetGame);
els.playAgain.addEventListener('click', resetGame);
els.closeModal.addEventListener('click', hideModal);
els.modal.addEventListener('click', (e) => {
  if (e.target === els.modal) hideModal();
});

window.addEventListener('resize', () => {
  if (!drag.active) render();
});

loadPlayerName();
loadLocalConfig().then(() => {
  Scores.init();
  resetGame();
});
