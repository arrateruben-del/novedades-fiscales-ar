// Crea un usuario o le cambia la contraseña, que se pide por teclado sin mostrarla.
// Con --borrar elimina la cuenta, sus sesiones y sus API tokens.
import readline from 'node:readline/promises';
import { Writable } from 'node:stream';
import { config } from '../src/config.js';
import { abrirBase, ahora } from '../src/db.js';
import { cifrarClave, validarAlta } from '../src/seguridad.js';

let oculto = false;
const salida = new Writable({ write: (t, _, listo) => { if (!oculto) process.stdout.write(t); listo(); } });
const consola = readline.createInterface({ input: process.stdin, output: salida, terminal: Boolean(process.stdin.isTTY) });
const lineas = consola[Symbol.asyncIterator]();
async function preguntar(texto, secreto = false) {
  process.stdout.write(texto);
  oculto = secreto;
  const { value = '' } = await lineas.next();
  oculto = false;
  if (secreto) process.stdout.write('\n');
  return value;
}

const usuario = (await preguntar('Usuario: ')).trim().toLowerCase();
if (process.argv.includes('--borrar')) {
  const seguro = (await preguntar(`Escribí de nuevo "${usuario}" para borrar la cuenta y sus tokens: `)).trim().toLowerCase();
  consola.close();
  const borrado = seguro === usuario && abrirBase(config.baseDatos).prepare('DELETE FROM usuarios WHERE usuario = ?').run(usuario).changes;
  console.log(borrado ? `Usuario "${usuario}" borrado.` : 'No se borró nada: el nombre no coincide o no existe.');
  process.exit(borrado ? 0 : 1);
}
const clave = await preguntar('Contraseña (mínimo 10 caracteres, no se ve al escribir): ', true);
const repetida = await preguntar('Repetila: ', true);
consola.close();

const problema = validarAlta(usuario, clave) || (clave !== repetida && 'Las contraseñas no coinciden.');
if (problema) {
  console.error(problema);
  process.exit(1);
}
const db = abrirBase(config.baseDatos);
const hash = await cifrarClave(clave);
const previo = db.prepare('SELECT id FROM usuarios WHERE usuario = ?').get(usuario);
if (previo) {
  db.prepare('UPDATE usuarios SET clave_hash = ? WHERE id = ?').run(hash, previo.id);
  db.prepare('DELETE FROM sesiones WHERE usuario_id = ?').run(previo.id);
  console.log(`Contraseña de "${usuario}" actualizada. Se cerraron sus sesiones; sus API tokens siguen activos.`);
} else {
  db.prepare('INSERT INTO usuarios (usuario, clave_hash, creado_en) VALUES (?, ?, ?)').run(usuario, hash, ahora());
  console.log(`Usuario "${usuario}" creado.`);
}
db.close();
