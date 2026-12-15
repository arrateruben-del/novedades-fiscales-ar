import path from 'node:path';
import express from 'express';
import { RAIZ } from './config.js';
import { ahora } from './db.js';
import { FUENTES } from './fuentes.js';
import { azar, cifrarClave, huella, limitador, validarAlta, verificarClave } from './seguridad.js';
import { TEMAS, existeTema } from './temas.js';
import { aFecha, normalizar } from './texto.js';

const DIAS_SESION = 7;
const MAXIMO_TOKENS = 20;
const HORA = 3600 * 1000;
const enDias = (d) => new Date(Date.now() + d * 24 * HORA).toISOString();

class ErrorPedido extends Error {
  constructor(estado, mensaje) {
    super(mensaje);
    this.estado = estado;
  }
}

export function crearApp({ db, lector, config }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.proxies);
  app.set('query parser', 'simple');

  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    if (config.cookieSegura) res.set('Strict-Transport-Security', 'max-age=31536000');
    next();
  });

  // Solo se publican estas rutas: nunca la raíz completa, donde están .env y la base de datos.
  app.get('/', (_, res) => res.sendFile(path.join(RAIZ, 'index.html')));
  for (const carpeta of ['privacy', 'terms', 'assets']) app.use(`/${carpeta}`, express.static(path.join(RAIZ, carpeta)));

  const api = express.Router();
  app.use('/api', api);
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    // Un formulario de otro sitio no puede mandar JSON: junto con SameSite evita pedidos cruzados.
    if (req.method === 'POST' && !req.is('application/json')) throw new ErrorPedido(415, 'Enviá el pedido como application/json.');
    next();
  });
  api.use(express.json({ limit: '10kb' }));

  const sql = {
    usuario: db.prepare('SELECT id, usuario, clave_hash FROM usuarios WHERE usuario = ?'),
    alta: db.prepare('INSERT OR IGNORE INTO usuarios (usuario, clave_hash, creado_en) VALUES (?, ?, ?)'),
    crearSesion: db.prepare('INSERT INTO sesiones (hash, usuario_id, expira_en) VALUES (?, ?, ?)'),
    sesion: db.prepare('SELECT u.id, u.usuario FROM sesiones s JOIN usuarios u ON u.id = s.usuario_id WHERE s.hash = ? AND s.expira_en > ?'),
    borrarSesion: db.prepare('DELETE FROM sesiones WHERE hash = ?'),
    borrarVencidas: db.prepare('DELETE FROM sesiones WHERE expira_en <= ?'),
    token: db.prepare('SELECT t.id AS token, u.id, u.usuario FROM tokens t JOIN usuarios u ON u.id = t.usuario_id WHERE t.hash = ? AND (t.expira_en IS NULL OR t.expira_en > ?)'),
    usarToken: db.prepare('UPDATE tokens SET ultimo_uso = ? WHERE id = ?'),
    tokens: db.prepare('SELECT id, nombre, prefijo, creado_en, expira_en, ultimo_uso FROM tokens WHERE usuario_id = ? ORDER BY id DESC'),
    contarTokens: db.prepare('SELECT COUNT(*) AS n FROM tokens WHERE usuario_id = ?'),
    crearToken: db.prepare('INSERT INTO tokens (usuario_id, nombre, prefijo, hash, creado_en, expira_en) VALUES (?, ?, ?, ?, ?, ?)'),
    borrarToken: db.prepare('DELETE FROM tokens WHERE id = ? AND usuario_id = ?'),
    lecturas: db.prepare('SELECT * FROM lecturas'),
    porFuente: db.prepare('SELECT fuente, COUNT(*) AS n FROM novedades GROUP BY fuente'),
    porTema: db.prepare('SELECT tema, COUNT(*) AS n FROM novedad_temas GROUP BY tema'),
    temasDe: db.prepare('SELECT tema FROM novedad_temas WHERE novedad_id = ?'),
    novedad: db.prepare('SELECT * FROM novedades WHERE id = ?'),
  };

  // --- Identidad -----------------------------------------------------------
  const intentosPorIp = limitador(20, 15 * 60_000);
  const intentosPorUsuario = limitador(8, 15 * 60_000);
  const altasPorIp = limitador(5, HORA);
  const pedidosPorUsuario = limitador(120, 60_000);

  const cookieDe = (req) => /(?:^|;\s*)sesion=([\w-]+)/.exec(req.headers.cookie || '')?.[1];
  const opcionesCookie = { httpOnly: true, sameSite: 'strict', secure: config.cookieSegura, path: '/' };

  function abrirSesion(res, usuario) {
    const valor = azar();
    sql.borrarVencidas.run(ahora());
    sql.crearSesion.run(huella(valor), usuario.id, enDias(DIAS_SESION));
    res.cookie('sesion', valor, { ...opcionesCookie, maxAge: DIAS_SESION * 24 * HORA });
  }

  function conSesion(req, _, next) {
    const valor = cookieDe(req);
    const usuario = valor && sql.sesion.get(huella(valor), ahora());
    if (!usuario) throw new ErrorPedido(401, 'Iniciá sesión para continuar.');
    req.usuario = usuario;
    next();
  }

  /** Lectura: alcanza con la sesión de la web o con un API token. */
  function conAcceso(req, res, next) {
    const token = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || '')?.[1] || req.get('x-api-key');
    if (token) {
      const dueno = sql.token.get(huella(token), ahora());
      if (!dueno) throw new ErrorPedido(401, 'El API token no es válido, venció o fue revocado.');
      sql.usarToken.run(ahora(), dueno.token);
      req.usuario = dueno;
    } else {
      conSesion(req, res, () => {});
    }
    if (!pedidosPorUsuario.permitir(req.usuario.id)) throw new ErrorPedido(429, 'Superaste los 120 pedidos por minuto. Esperá un momento.');
    next();
  }

  api.get('/salud', (_, res) => res.json({ estado: 'ok', registro_abierto: config.registroAbierto }));

  api.post('/login', async (req, res) => {
    const { usuario, clave } = req.body ?? {};
    if (typeof usuario !== 'string' || typeof clave !== 'string' || usuario.length > 40 || clave.length > 200) throw new ErrorPedido(400, 'Completá usuario y contraseña.');
    const nombre = usuario.trim().toLowerCase();
    if (!intentosPorIp.permitir(req.ip) || !intentosPorUsuario.permitir(nombre))
      throw new ErrorPedido(429, 'Demasiados intentos. Probá de nuevo en 15 minutos.');
    const fila = sql.usuario.get(nombre);
    if (!(await verificarClave(clave, fila?.clave_hash))) throw new ErrorPedido(401, 'Usuario o contraseña incorrectos.');
    intentosPorUsuario.olvidar(nombre);
    abrirSesion(res, fila);
    res.json({ usuario: fila.usuario });
  });

  api.post('/registro', async (req, res) => {
    if (!config.registroAbierto) throw new ErrorPedido(403, 'El registro está cerrado. Pedile una cuenta a quien administra la API.');
    const nombre = String(req.body?.usuario ?? '').trim().toLowerCase();
    const problema = validarAlta(nombre, req.body?.clave);
    if (problema) throw new ErrorPedido(400, problema);
    if (!altasPorIp.permitir(req.ip)) throw new ErrorPedido(429, 'Demasiadas cuentas creadas desde esta conexión. Probá más tarde.');
    const alta = sql.alta.run(nombre, await cifrarClave(req.body.clave), ahora());
    if (!alta.changes) throw new ErrorPedido(409, 'Ese nombre de usuario ya existe.');
    abrirSesion(res, { id: alta.lastInsertRowid });
    res.status(201).json({ usuario: nombre });
  });

  api.post('/logout', (req, res) => {
    const valor = cookieDe(req);
    if (valor) sql.borrarSesion.run(huella(valor));
    res.clearCookie('sesion', opcionesCookie).json({ ok: true });
  });

  api.get('/yo', conSesion, (req, res) => res.json({ usuario: req.usuario.usuario }));

  // --- API tokens (solo desde la web, nunca con otro token) -------------------
  api.get('/tokens', conSesion, (req, res) => res.json({ tokens: sql.tokens.all(req.usuario.id) }));

  api.post('/tokens', conSesion, (req, res) => {
    const nombre = typeof req.body?.nombre === 'string' ? req.body.nombre.trim() : '';
    const dias = req.body?.dias ?? null;
    if (!nombre || nombre.length > 60) throw new ErrorPedido(400, 'Poné un nombre de hasta 60 caracteres, por ejemplo "n8n".');
    if (dias !== null && !(Number.isInteger(dias) && dias >= 1 && dias <= 3650)) throw new ErrorPedido(400, 'La duración va de 1 a 3650 días.');
    if (sql.contarTokens.get(req.usuario.id).n >= MAXIMO_TOKENS) throw new ErrorPedido(409, `Llegaste a ${MAXIMO_TOKENS} tokens. Revocá alguno para crear otro.`);
    const token = `nov_${azar()}`;
    const expira = dias ? enDias(dias) : null;
    const alta = sql.crearToken.run(req.usuario.id, nombre, token.slice(0, 10), huella(token), ahora(), expira);
    res.status(201).json({ id: alta.lastInsertRowid, nombre, token, expira_en: expira, aviso: 'Copialo ahora: no se vuelve a mostrar.' });
  });

  api.delete('/tokens/:id', conSesion, (req, res) => {
    if (!sql.borrarToken.run(Number(req.params.id) || 0, req.usuario.id).changes) throw new ErrorPedido(404, 'No existe ese token.');
    res.json({ ok: true });
  });

  // --- Datos -----------------------------------------------------------------
  api.get('/temas', conAcceso, (_, res) => {
    const cantidad = new Map(sql.porTema.all().map((f) => [f.tema, f.n]));
    res.json({ temas: TEMAS.map(({ id, nombre, area }) => ({ id, nombre, area, cantidad: cantidad.get(id) ?? 0 })) });
  });

  api.get('/fuentes', conAcceso, (_, res) => {
    const lecturas = new Map(sql.lecturas.all().map((f) => [f.fuente, f]));
    const cantidad = new Map(sql.porFuente.all().map((f) => [f.fuente, f.n]));
    res.json({
      leyendo: lector.leyendo(),
      fuentes: FUENTES.map((f) => {
        const l = lecturas.get(f.id);
        return {
          id: f.id, nombre: f.nombre, tipo: f.tipo, portal: f.portal,
          estado: !f.leer ? 'no_disponible' : f.parcial ? 'parcial' : 'activa',
          metodo: f.metodo ?? null, detalle: f.motivo ?? f.aclaracion ?? null,
          cada_minutos: f.cadaMin ?? null, cantidad: cantidad.get(f.id) ?? 0,
          ultima_lectura: l?.ultima_lectura ?? null, ultima_correcta: l?.ultima_correcta ?? null, error: l?.error ?? null,
        };
      }),
    });
  });

  const presentar = ({ id, fuente, titulo, resumen, url, fecha, detectada_en }) => ({
    id, titulo, resumen, url, fecha, detectada_en,
    fuente, fuente_nombre: FUENTES.find((f) => f.id === fuente)?.nombre ?? fuente,
    temas: sql.temasDe.all(id).map((t) => t.tema),
  });

  api.get('/novedades', conAcceso, (req, res) => {
    const valor = (n) => (Array.isArray(req.query[n]) ? req.query[n].join(',') : req.query[n])?.trim() || null;
    const lista = (n) => (valor(n) ?? '').split(',').map((x) => x.trim()).filter(Boolean);
    const entero = (n, defecto, min, max) => {
      if (valor(n) === null) return defecto;
      const x = Number(valor(n));
      if (!Number.isInteger(x) || x < min || x > max) throw new ErrorPedido(400, `"${n}" tiene que ser un número entero entre ${min} y ${max}.`);
      return x;
    };
    const dia = (n) => {
      if (valor(n) === null) return null;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(valor(n)) || !aFecha(valor(n))) throw new ErrorPedido(400, `"${n}" va con formato AAAA-MM-DD.`);
      return valor(n);
    };
    const condiciones = [];
    const datos = [];
    const agregar = (condicion, ...valores) => {
      condiciones.push(condicion);
      datos.push(...valores);
    };
    const signos = (v) => v.map(() => '?').join(', ');

    const temas = lista('tema');
    const malTema = temas.find((t) => !existeTema(t));
    if (malTema) throw new ErrorPedido(400, `No existe el tema "${malTema}". Consultá /api/temas.`);
    const area = valor('area');
    if (area) {
      if (!['impositivo', 'laboral'].includes(area)) throw new ErrorPedido(400, '"area" puede ser impositivo o laboral.');
      const delArea = TEMAS.filter((t) => t.area === area).map((t) => t.id);
      agregar(`id IN (SELECT novedad_id FROM novedad_temas WHERE tema IN (${signos(delArea)}))`, ...delArea);
    }
    if (temas.length) agregar(`id IN (SELECT novedad_id FROM novedad_temas WHERE tema IN (${signos(temas)}))`, ...temas);

    const fuentes = lista('fuente');
    const malFuente = fuentes.find((f) => !FUENTES.some((x) => x.id === f));
    if (malFuente) throw new ErrorPedido(400, `No existe la fuente "${malFuente}". Consultá /api/fuentes.`);
    if (fuentes.length) agregar(`fuente IN (${signos(fuentes)})`, ...fuentes);

    const palabras = normalizar(valor('q') ?? '').split(' ').filter(Boolean).slice(0, 8);
    for (const p of palabras) agregar("texto LIKE ? ESCAPE '\\'", `%${p.replace(/[\\%_]/g, '\\$&')}%`);

    if (dia('desde')) agregar('dia >= ?', dia('desde'));
    if (dia('hasta')) agregar('dia <= ?', dia('hasta'));

    const despuesDe = entero('despues_de', null, 0, Number.MAX_SAFE_INTEGER);
    if (despuesDe !== null) agregar('id > ?', despuesDe);
    const limite = entero('limite', 50, 1, 200);
    const pagina = entero('pagina', 1, 1, 100_000);

    const donde = condiciones.length ? `WHERE ${condiciones.join(' AND ')}` : '';
    const total = db.prepare(`SELECT COUNT(*) AS n FROM novedades ${donde}`).get(...datos).n;
    const filas = db
      .prepare(`SELECT * FROM novedades ${donde} ORDER BY ${despuesDe === null ? 'dia DESC, id DESC' : 'id ASC'} LIMIT ? OFFSET ?`)
      .all(...datos, limite, (pagina - 1) * limite);
    res.json({
      total, pagina, limite,
      // Con "despues_de", este valor es el que hay que mandar en la próxima consulta.
      ultimo_id: filas.reduce((m, f) => Math.max(m, f.id), despuesDe ?? 0),
      novedades: filas.map(presentar),
    });
  });

  api.get('/novedades/:id', conAcceso, (req, res) => {
    const fila = sql.novedad.get(Number(req.params.id) || 0);
    if (!fila) throw new ErrorPedido(404, 'No existe esa novedad.');
    res.json(presentar(fila));
  });

  api.post('/actualizar', conSesion, (_, res) => {
    const fuentes = lector.leyendo() ? [] : lector.pendientes({ forzar: true });
    if (fuentes.length) lector.leer({ forzar: true }).catch((e) => console.error('[lectura]', e));
    res.status(202).json({ leyendo: lector.leyendo(), fuentes });
  });

  api.use((_, __, next) => next(new ErrorPedido(404, 'No existe ese recurso.')));
  app.use((_, res) => res.status(404).type('text').send('No existe esa página.'));

  app.use((e, req, res, next) => {
    const estado = e.estado || (e.status >= 400 && e.status < 500 ? e.status : 500);
    if (estado === 500) console.error('[error]', e);
    const mensaje = e.estado ? e.message : estado === 500 ? 'Error interno.' : 'El pedido no es válido.';
    res.status(estado).json({ error: mensaje });
  });

  return app;
}
