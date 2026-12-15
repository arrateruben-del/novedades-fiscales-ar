import * as cheerio from 'cheerio';
import { ahora } from './db.js';
import { crearDescargador } from './descargas.js';
import { FUENTES } from './fuentes.js';
import { clasificar, esActoDePersonal, esImpositivoOLaboral } from './temas.js';
import { aFecha, limpiar, normalizar, recortar } from './texto.js';

const MAXIMO_DETALLES = 25; // notas que se abren por lectura para completar la fecha

/** Busca la fecha de publicación que declara la propia página. */
export function fechaDeNota(html) {
  const $ = cheerio.load(html);
  return (
    aFecha($('meta[property="article:published_time"]').attr('content')) ||
    aFecha(html.match(/"datePublished"\s*:\s*"([^"]+)"/)?.[1]) ||
    aFecha($('.field--name-created time, time[pubdate]').first().attr('datetime')) ||
    aFecha($('[datatype="xsd:dateTime"][content]').first().attr('content')) ||
    aFecha(limpiar($('body').text()).match(/Publicado: (\d{1,2}\/\d{1,2}\/\d{4})/)?.[1])
  );
}

export function crearLector({ db, userAgent, web, fuentes = FUENTES, registrar = console.log }) {
  const bajador = web || crearDescargador({ db, userAgent });
  const consulta = {
    existe: db.prepare('SELECT 1 FROM novedades WHERE url = ?'),
    insertar: db.prepare('INSERT OR IGNORE INTO novedades (fuente, titulo, resumen, url, fecha, detectada_en, dia, texto) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
    tema: db.prepare('INSERT OR IGNORE INTO novedad_temas (novedad_id, tema) VALUES (?, ?)'),
    vista: db.prepare('SELECT 1 FROM detalles_vistos WHERE url = ?'),
    marcar: db.prepare('INSERT OR IGNORE INTO detalles_vistos (url, vista_en) VALUES (?, ?)'),
    estado: db.prepare('SELECT * FROM lecturas WHERE fuente = ?'),
    guardarEstado: db.prepare(`
      INSERT INTO lecturas (fuente, ultima_lectura, ultima_correcta, error, encontradas, nuevas) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(fuente) DO UPDATE SET ultima_lectura = excluded.ultima_lectura,
        ultima_correcta = COALESCE(excluded.ultima_correcta, ultima_correcta), error = excluded.error,
        encontradas = excluded.encontradas, nuevas = excluded.nuevas`),
  };
  let enCurso = null;

  function guardar(fuente, item, temas, primeraVez) {
    const resumen = recortar(item.resumen) || null;
    db.exec('BEGIN IMMEDIATE');
    try {
      const momento = ahora();
      const dia = item.fecha ?? (primeraVez ? null : aFecha(momento));
      const r = consulta.insertar.run(fuente.id, item.titulo, resumen, item.url, item.fecha ?? null, momento, dia, normalizar(`${item.titulo} ${resumen ?? ''}`));
      if (r.changes) for (const t of temas) consulta.tema.run(r.lastInsertRowid, t);
      db.exec('COMMIT');
      return r.changes > 0;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }

  async function leerFuente(fuente) {
    const primeraVez = !consulta.estado.get(fuente.id)?.ultima_correcta;
    let encontradas = 0;
    let nuevas = 0;
    let error = null;
    const pendientes = new Map();
    // Una página se da por leída recién cuando todo lo suyo quedó guardado: si el proceso se corta, se relee.
    const confirmaciones = [];
    const diferir = (metodo) => async (...args) => {
      const r = await bajador[metodo](...args);
      return r && { ...r, confirmar: () => confirmaciones.push(r.confirmar) };
    };

    const emitir = (item) => {
      if (!item.url || !item.titulo) return;
      encontradas++;
      if (consulta.existe.get(item.url)) return;
      const propios = clasificar(item.titulo, recortar(item.resumen, 1200), item.claves);
      const temas = [...new Set([...(fuente.temasFijos ?? []), ...propios])];
      // Sin tema no es una novedad de esta API; en portales generales, además, tiene que ser impositiva o laboral.
      if (!(fuente.general ? temas.some(esImpositivoOLaboral) : temas.length)) return;
      if (fuente.sinPersonal && esActoDePersonal(`${item.titulo} ${item.resumen ?? ''}`)) return;
      if (fuente.completarFecha && !item.fecha) pendientes.set(item.url, [item, temas]);
      else if (guardar(fuente, item, temas, primeraVez)) nuevas++;
    };

    try {
      await fuente.leer({
        web: { texto: diferir('texto'), archivo: diferir('archivo') },
        emitir,
        yaVista: (url) => Boolean(consulta.vista.get(url)),
        marcarVista: (url) => consulta.marcar.run(url, ahora()),
      });
    } catch (e) {
      error = e.message;
    }

    let detalles = 0;
    for (const [item, temas] of pendientes.values()) {
      if (consulta.existe.get(item.url)) continue;
      if (detalles++ < MAXIMO_DETALLES) {
        try {
          item.fecha = fechaDeNota((await bajador.texto(item.url)).cuerpo);
        } catch {
          // Sin fecha de publicación, la novedad se guarda igual con fecha nula.
        }
      }
      if (guardar(fuente, item, temas, primeraVez)) nuevas++;
    }

    for (const confirmar of confirmaciones) confirmar();

    const momento = ahora();
    consulta.guardarEstado.run(fuente.id, momento, error ? null : momento, error, encontradas, nuevas);
    registrar(`[lectura] ${fuente.id}: ${error ? `ERROR ${error}` : `${encontradas} encontradas, ${nuevas} nuevas`}`);
    return { fuente: fuente.id, encontradas, nuevas, error };
  }

  function corresponde(fuente, forzar) {
    if (!fuente.leer) return false;
    if (fuente.horarioUtc) {
      const hora = new Date().getUTCHours();
      if (hora < fuente.horarioUtc[0] || hora >= fuente.horarioUtc[1]) return false;
    }
    const ultima = consulta.estado.get(fuente.id)?.ultima_lectura;
    // Ni siquiera a pedido se relee una fuente antes de 30 minutos, o antes de lo que pida su robots.txt.
    const minutos = forzar && !fuente.horarioUtc ? Math.min(30, fuente.cadaMin) : fuente.cadaMin;
    return !ultima || Date.now() - Date.parse(ultima) >= minutos * 60_000;
  }

  const pendientes = ({ forzar = false, solo } = {}) => fuentes.filter((f) => (!solo || solo.includes(f.id)) && corresponde(f, forzar));

  /** Lee las fuentes que correspondan. Si ya hay una lectura en curso, devuelve esa. */
  function leer(opciones) {
    enCurso ??= Promise.all(pendientes(opciones).map(leerFuente)).finally(() => (enCurso = null));
    return enCurso;
  }

  return { leer, leyendo: () => Boolean(enCurso), pendientes: (o) => pendientes(o).map((f) => f.id) };
}
