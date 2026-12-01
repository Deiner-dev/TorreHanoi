// Netlify Function: API del ranking.
// El token de Turso solo vive aquí (variables de entorno), nunca llega al navegador.
//
//   GET  /api/puntajes?discos=5  -> { ranking: [{ id, nombre, movimientos, ms, fecha }] }
//   POST /api/puntajes           -> body { nombre, discos, movimientos, ms } -> { id, posicion }

const RANKING_LIMIT = 10;
const MAX_MS = 24 * 60 * 60 * 1000; // 24 horas
const MAX_MOVES = 100000;

export const config = { path: '/api/puntajes' };

function databaseUrl() {
  return (process.env.TURSO_DATABASE_URL || '')
    .trim()
    .replace(/^libsql:\/\//, 'https://')
    .replace(/\/+$/, '');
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

// Ejecuta una consulta con la API HTTP de libSQL (Turso).
async function execute(sql, args = []) {
  const res = await fetch(`${databaseUrl()}/v2/pipeline`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${(process.env.TURSO_AUTH_TOKEN || '').trim()}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      requests: [{ type: 'execute', stmt: { sql, args: args.map(toValue) } }, { type: 'close' }],
    }),
  });
  if (!res.ok) throw new Error(`Turso respondió HTTP ${res.status}: ${await res.text()}`);

  const first = (await res.json()).results[0];
  if (first.type !== 'ok') throw new Error(first.error?.message || 'Error en la base de datos');

  const result = first.response.result;
  const cols = result.cols.map((c) => c.name);
  return {
    rows: result.rows.map((row) => Object.fromEntries(row.map((cell, i) => [cols[i], fromValue(cell)]))),
    lastInsertRowid: result.last_insert_rowid === null ? null : Number(result.last_insert_rowid),
  };
}

const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });

function parseDiscos(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 3 && n <= 8 ? n : null;
}

async function getRanking(req) {
  const discos = parseDiscos(new URL(req.url).searchParams.get('discos'));
  if (!discos) return json(400, { error: 'discos debe ser un número entero entre 3 y 8.' });

  const { rows } = await execute(
    `SELECT id, nombre_usuario, movimientos, minutos, fecha_registro FROM puntajes
     WHERE discos = ?
     ORDER BY movimientos ASC, minutos ASC, id ASC
     LIMIT ?`,
    [discos, RANKING_LIMIT],
  );

  return json(200, {
    ranking: rows.map((r) => ({
      id: r.id,
      nombre: r.nombre_usuario,
      movimientos: r.movimientos,
      ms: Math.round(Number(r.minutos) * 60000),
      fecha: r.fecha_registro,
    })),
  });
}

async function saveScore(req) {
  let body;
  try {
    body = await req.json();
  } catch {
    return json(400, { error: 'El cuerpo debe ser JSON.' });
  }

  const nombre = typeof body?.nombre === 'string' ? body.nombre.trim() : '';
  const discos = parseDiscos(body?.discos);
  const movimientos = Number(body?.movimientos);
  const ms = Number(body?.ms);

  const nameLength = Array.from(nombre).length;
  if (nameLength < 1 || nameLength > 30) {
    return json(400, { error: 'El nombre debe tener entre 1 y 30 caracteres.' });
  }
  if (!discos) return json(400, { error: 'discos debe ser un número entero entre 3 y 8.' });
  // Nadie puede resolver la torre con menos de 2^n - 1 movimientos.
  if (!Number.isInteger(movimientos) || movimientos < 2 ** discos - 1 || movimientos > MAX_MOVES) {
    return json(400, { error: 'Cantidad de movimientos no válida.' });
  }
  if (!Number.isInteger(ms) || ms <= 0 || ms > MAX_MS) {
    return json(400, { error: 'Tiempo no válido.' });
  }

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

  return json(201, { id: lastInsertRowid, posicion: rows[0].mejores + 1 });
}

export default async (req) => {
  if (!databaseUrl() || !process.env.TURSO_AUTH_TOKEN) {
    console.error('Faltan las variables de entorno TURSO_DATABASE_URL o TURSO_AUTH_TOKEN.');
    return json(500, { error: 'El servidor no tiene configurada la base de datos.' });
  }

  try {
    if (req.method === 'GET') return await getRanking(req);
    if (req.method === 'POST') return await saveScore(req);
    return json(405, { error: 'Método no permitido.' }, { Allow: 'GET, POST' });
  } catch (err) {
    console.error(err);
    return json(502, { error: 'No se pudo conectar con la base de datos.' });
  }
};
