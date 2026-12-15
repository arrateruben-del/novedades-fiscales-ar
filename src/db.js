import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function abrirBase(archivo) {
  if (archivo !== ':memory:') fs.mkdirSync(path.dirname(archivo), { recursive: true });
  const db = new DatabaseSync(archivo);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS usuarios (
      id INTEGER PRIMARY KEY,
      usuario TEXT NOT NULL UNIQUE,
      clave_hash TEXT NOT NULL,
      creado_en TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sesiones (
      hash TEXT PRIMARY KEY,
      usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
      expira_en TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tokens (
      id INTEGER PRIMARY KEY,
      usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
      nombre TEXT NOT NULL,
      prefijo TEXT NOT NULL,
      hash TEXT NOT NULL UNIQUE,
      creado_en TEXT NOT NULL,
      expira_en TEXT,
      ultimo_uso TEXT
    );
    CREATE TABLE IF NOT EXISTS novedades (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      fuente TEXT NOT NULL,
      titulo TEXT NOT NULL,
      resumen TEXT,
      url TEXT NOT NULL UNIQUE,
      fecha TEXT,
      detectada_en TEXT NOT NULL,
      -- Día con el que se ordena y se filtra: la publicación o, si no se conoce, la detección.
      -- Queda vacío en lo que ya estaba publicado cuando la fuente se leyó por primera vez.
      dia TEXT,
      texto TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS novedades_fuente ON novedades(fuente);
    CREATE INDEX IF NOT EXISTS novedades_orden ON novedades(dia DESC, id DESC);
    CREATE TABLE IF NOT EXISTS novedad_temas (
      novedad_id INTEGER NOT NULL REFERENCES novedades(id) ON DELETE CASCADE,
      tema TEXT NOT NULL,
      PRIMARY KEY (novedad_id, tema)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS novedad_temas_tema ON novedad_temas(tema);
    CREATE TABLE IF NOT EXISTS lecturas (
      fuente TEXT PRIMARY KEY,
      ultima_lectura TEXT,
      ultima_correcta TEXT,
      error TEXT,
      encontradas INTEGER NOT NULL DEFAULT 0,
      nuevas INTEGER NOT NULL DEFAULT 0
    );
    -- Validadores HTTP: permiten preguntar "¿cambió?" sin volver a bajar el contenido.
    CREATE TABLE IF NOT EXISTS validadores (url TEXT PRIMARY KEY, etag TEXT, modificada TEXT);
    -- Páginas de detalle ya leídas: no se vuelven a pedir.
    CREATE TABLE IF NOT EXISTS detalles_vistos (url TEXT PRIMARY KEY, vista_en TEXT NOT NULL);
  `);
  return db;
}

export const ahora = () => new Date().toISOString();
