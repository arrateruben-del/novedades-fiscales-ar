// Lee las fuentes una vez y termina. Uso: npm run leer [-- id-de-fuente ...]
import { config } from '../src/config.js';
import { abrirBase } from '../src/db.js';
import { crearLector } from '../src/lector.js';

const ids = process.argv.slice(2);
const opciones = { forzar: true, solo: ids.length ? ids : undefined };
const db = abrirBase(config.baseDatos);
const lector = crearLector({ db, userAgent: config.userAgent });
console.log(`Leyendo: ${lector.pendientes(opciones).join(', ') || 'nada pendiente'}`);
const r = await lector.leer(opciones);
console.log(`Listo: ${r.reduce((s, x) => s + x.nuevas, 0)} novedades nuevas, ${r.filter((x) => x.error).length} fuentes con error.`);
db.close();
