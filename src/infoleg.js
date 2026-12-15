import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { aFecha, limpiar } from './texto.js';

const DATASET = 'https://datos.jus.gob.ar/dataset/d9a963ea-8b1d-4ca3-9dd9-07a4773e8c23/resource/bf0ec116-ad4e-4572-a476-e57167a84403/download/base-infoleg-normativa-nacional.zip';
const DIAS = 120;

/** Abre el primer archivo de un ZIP como flujo, sin cargarlo entero en memoria. */
export async function abrirZip(ruta) {
  const fd = await fs.promises.open(ruta);
  try {
    const { size } = await fd.stat();
    const cola = Buffer.alloc(Math.min(size, 65_557));
    await fd.read(cola, 0, cola.length, size - cola.length);
    const fin = cola.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
    if (fin < 0) throw new Error('El archivo de Infoleg no es un ZIP válido');
    const central = Buffer.alloc(46);
    await fd.read(central, 0, 46, cola.readUInt32LE(fin + 16));
    const metodo = central.readUInt16LE(10);
    const comprimido = central.readUInt32LE(20);
    const inicio = central.readUInt32LE(42);
    if (central.readUInt32LE(0) !== 0x02014b50 || comprimido === 0xffffffff || ![0, 8].includes(metodo))
      throw new Error('Formato de ZIP no contemplado');
    const local = Buffer.alloc(30);
    await fd.read(local, 0, 30, inicio);
    const datos = inicio + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
    const lectura = fs.createReadStream(ruta, { start: datos, end: datos + comprimido - 1 });
    if (metodo === 0) return lectura;
    const inflado = zlib.createInflateRaw();
    lectura.on('error', (e) => inflado.destroy(e));
    return lectura.pipe(inflado);
  } finally {
    await fd.close();
  }
}

/** CSV con comillas y saltos de línea internos, leído de a partes. */
export async function* leerCsv(flujo) {
  flujo.setEncoding('utf8');
  let campo = '';
  let fila = [];
  let comillas = false;
  let cierre = false; // vimos una comilla y falta saber si cierra o es doble
  let primero = true;
  for await (let parte of flujo) {
    if (primero) {
      parte = parte.replace(/^\uFEFF/, '');
      primero = false;
    }
    for (const c of parte) {
      if (cierre) {
        cierre = false;
        if (c === '"') { campo += '"'; continue; }
        comillas = false;
      }
      if (comillas) {
        if (c === '"') cierre = true;
        else campo += c;
      } else if (c === '"') comillas = true;
      else if (c === ',') { fila.push(campo); campo = ''; }
      else if (c === '\n') { fila.push(campo); campo = ''; yield fila; fila = []; }
      else if (c !== '\r') campo += c;
    }
  }
  if (campo || fila.length) yield [...fila, campo];
}

export async function* normasRecientes(flujo, desde) {
  let columnas = null;
  for await (const fila of leerCsv(flujo)) {
    if (!columnas) { columnas = fila; continue; }
    const n = Object.fromEntries(columnas.map((c, i) => [c, fila[i] ?? '']));
    const fecha = aFecha(n.fecha_boletin);
    if (!fecha || fecha < desde || !/^\d+$/.test(n.id_norma)) continue;
    const numero = /^\d+$/.test(n.numero_norma) ? ` ${n.numero_norma}` : '';
    const norma = limpiar(`${n.tipo_norma} ${n.clase_norma}`) + numero;
    yield {
      titulo: limpiar([norma, n.organismo_origen, n.titulo_resumido].filter(Boolean).join(' · ')),
      resumen: limpiar(n.texto_resumido),
      url: `https://servicios.infoleg.gob.ar/infolegInternet/verNorma.do?id=${n.id_norma}`,
      fecha,
    };
  }
}

export async function leerInfoleg({ web, emitir }) {
  const carpeta = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'infoleg-'));
  try {
    const bajada = await web.archivo(DATASET, path.join(carpeta, 'base.zip'), { condicional: true });
    if (!bajada) return;
    const desde = new Date(Date.now() - DIAS * 24 * 3600 * 1000).toISOString().slice(0, 10);
    for await (const norma of normasRecientes(await abrirZip(bajada.ruta), desde)) emitir(norma);
    bajada.confirmar();
  } finally {
    await fs.promises.rm(carpeta, { recursive: true, force: true });
  }
}
