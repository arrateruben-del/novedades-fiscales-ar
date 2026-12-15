import fs from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { interpretarRobots, reglasPara, SIN_REGLAS } from './robots.js';

const DEMORA_MINIMA = 10; // segundos entre pedidos al mismo sitio, aunque su robots.txt no lo pida
const MAXIMO_TEXTO = 12 * 1024 * 1024;
const UN_DIA = 24 * 3600 * 1000;

/** Milisegundos que pide esperar Retry-After (segundos o fecha); una hora si no lo aclara, un día como máximo. */
function pausaPedida(valor) {
  const ms = /^\d+$/.test(valor ?? '') ? Number(valor) * 1000 : Date.parse(valor ?? '') - Date.now();
  return Math.min(Math.max(Number.isFinite(ms) ? ms : 3600_000, 60_000), UN_DIA);
}

export class NoPermitido extends Error {}

/**
 * Único punto de salida a internet. Garantiza, para todas las fuentes:
 * robots.txt consultado y respetado (también al seguir redirecciones), un pedido
 * por vez y con pausa por sitio, User-Agent propio y pedidos condicionales.
 */
export function crearDescargador({ userAgent, db, fetch: traer = fetch, demoraMinima = DEMORA_MINIMA }) {
  const colas = new Map();
  const ultimos = new Map();
  const robots = new Map();
  const pausas = new Map(); // sitios que pidieron bajar el ritmo
  const leerValidador = db.prepare('SELECT etag, modificada FROM validadores WHERE url = ?');
  const guardarValidador = db.prepare(
    'INSERT INTO validadores (url, etag, modificada) VALUES (?, ?, ?) ON CONFLICT(url) DO UPDATE SET etag = excluded.etag, modificada = excluded.modificada',
  );

  async function crudo(url, demora, cabeceras = {}, limiteMs = 45_000) {
    const sitio = new URL(url).host;
    if (pausas.get(sitio) > Date.now()) throw new Error('El sitio pidió esperar: se retoma más tarde');
    const espera = (ultimos.get(sitio) ?? 0) + Math.max(demoraMinima, demora) * 1000 - Date.now();
    if (espera > 0) await new Promise((r) => setTimeout(r, espera));
    try {
      const r = await traer(url, {
        redirect: 'manual',
        headers: { 'User-Agent': userAgent, 'Accept-Language': 'es-AR,es;q=0.9', ...cabeceras },
        signal: AbortSignal.timeout(limiteMs),
      });
      if (r.status === 429 || r.status === 503) pausas.set(sitio, Date.now() + pausaPedida(r.headers.get('retry-after')));
      return r;
    } catch (e) {
      throw new Error(e.name === 'TimeoutError' ? 'El sitio no respondió a tiempo' : `No se pudo conectar (${e.cause?.code || e.message})`);
    } finally {
      ultimos.set(sitio, Date.now());
    }
  }

  async function reglas(url) {
    const { origin } = new URL(url);
    const guardado = robots.get(origin);
    if (guardado && guardado.hasta > Date.now()) return guardado.reglas;
    let destino = `${origin}/robots.txt`;
    let r;
    for (let i = 0; i < 5; i++) {
      r = await crudo(destino, 0);
      if (r.status < 300 || r.status >= 400 || !r.headers.get('location')) break;
      await r.body?.cancel();
      destino = new URL(r.headers.get('location'), destino).href;
    }
    const cuerpo = await r.text();
    if (r.status >= 500 || r.status === 429) throw new Error(`robots.txt respondió ${r.status}: no se lee el sitio hasta poder consultarlo`);
    // Sin robots.txt (4xx) o con una página HTML en su lugar, no hay reglas declaradas.
    const valido = r.ok && !/^\s*</.test(cuerpo);
    const resultado = valido ? reglasPara(interpretarRobots(cuerpo), userAgent) : SIN_REGLAS;
    robots.set(origin, { reglas: resultado, hasta: Date.now() + UN_DIA });
    return resultado;
  }

  async function pedir(url, { condicional = false, demora = 0, limiteMs } = {}) {
    let destino = url;
    for (let saltos = 0; saltos < 6; saltos++) {
      const regla = await reglas(destino);
      const { pathname, search } = new URL(destino);
      if (!regla.permite(pathname + search)) throw new NoPermitido(`robots.txt no permite leer ${destino}`);
      const cabeceras = {};
      const previo = condicional && leerValidador.get(url);
      if (previo?.etag) cabeceras['If-None-Match'] = previo.etag;
      if (previo?.modificada) cabeceras['If-Modified-Since'] = previo.modificada;
      const r = await crudo(destino, Math.max(regla.demora, demora), cabeceras, limiteMs);
      if (r.status === 304) return null;
      if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
        await r.body?.cancel();
        destino = new URL(r.headers.get('location'), destino).href;
        if (!/^https?:/.test(destino)) throw new Error('Redirección no válida');
        continue;
      }
      if (!r.ok) {
        await r.body?.cancel();
        throw new Error(r.status === 429 ? 'El sitio pidió bajar el ritmo (429): se retoma más tarde' : `El sitio respondió ${r.status}`);
      }
      return r;
    }
    throw new Error('Demasiadas redirecciones');
  }

  /** Encola por sitio: nunca hay dos pedidos simultáneos al mismo servidor. */
  function enCola(url, tarea) {
    const sitio = new URL(url).host;
    const turno = (colas.get(sitio) ?? Promise.resolve()).catch(() => {}).then(tarea);
    colas.set(sitio, turno);
    return turno;
  }

  const recordar = (url, r) => () => {
    const etag = r.headers.get('etag');
    const modificada = r.headers.get('last-modified');
    if (etag || modificada) guardarValidador.run(url, etag, modificada);
  };

  return {
    /** Devuelve { cuerpo, confirmar } o null si el sitio informa que no cambió (304). */
    texto: (url, opciones = {}) =>
      enCola(url, async () => {
        const r = await pedir(url, opciones);
        if (!r) return null;
        const datos = Buffer.from(await r.arrayBuffer());
        if (datos.length > MAXIMO_TEXTO) throw new Error('La respuesta es demasiado grande');
        const declarado = /charset=["']?([\w-]+)/i.exec(r.headers.get('content-type') || '')?.[1];
        const enHtml = /<meta[^>]+charset=["']?([\w-]+)/i.exec(datos.subarray(0, 4096).toString('latin1'))?.[1];
        let cuerpo;
        try {
          cuerpo = new TextDecoder(opciones.charset || declarado || enHtml || 'utf-8').decode(datos);
        } catch {
          cuerpo = datos.toString('utf8');
        }
        // "confirmar" se llama recién cuando el contenido se guardó: si algo falla, se vuelve a leer.
        return { cuerpo, confirmar: recordar(url, r) };
      }),

    archivo: (url, ruta, opciones = {}) =>
      enCola(url, async () => {
        const r = await pedir(url, { limiteMs: 15 * 60_000, ...opciones });
        if (!r) return null;
        await pipeline(Readable.fromWeb(r.body), fs.createWriteStream(ruta));
        return { ruta, confirmar: recordar(url, r) };
      }),
  };
}
