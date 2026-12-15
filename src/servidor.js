import { config } from './config.js';
import { abrirBase } from './db.js';
import { crearApp } from './app.js';
import { crearLector } from './lector.js';

const db = abrirBase(config.baseDatos);
const lector = crearLector({ db, userAgent: config.userAgent });
const servidor = crearApp({ db, lector, config }).listen(config.puerto, config.host, (e) => {
  if (e) {
    console.error(`No se pudo iniciar: ${e.message}`);
    process.exit(1);
  }
  console.log(`API lista en http://${config.host}:${config.puerto}`);
  if (!db.prepare('SELECT 1 FROM usuarios LIMIT 1').get()) console.log('Todavía no hay usuarios. Creá el primero con: npm run usuario');
});

if (config.lecturaAutomatica) {
  const tanda = () => lector.leer().catch((e) => console.error('[lectura]', e));
  setTimeout(tanda, 2000);
  setInterval(tanda, 5 * 60_000); // cada fuente respeta además su propia frecuencia
}

for (const senal of ['SIGINT', 'SIGTERM'])
  process.on(senal, () => servidor.close(() => process.exit(0)) && setTimeout(() => process.exit(0), 3000).unref());
