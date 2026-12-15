import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt);
const PARAMETROS = { N: 2 ** 16, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };

/** Guarda sal y resultado de scrypt; la contraseña nunca se almacena. */
export async function cifrarClave(clave) {
  const sal = crypto.randomBytes(16);
  const hash = await scrypt(clave.normalize('NFKC'), sal, 64, PARAMETROS);
  return `scrypt$${sal.toString('base64url')}$${hash.toString('base64url')}`;
}

// Se usa cuando el usuario no existe, para que la respuesta tarde lo mismo y no lo delate.
const FALSO = `scrypt$${crypto.randomBytes(16).toString('base64url')}$${crypto.randomBytes(64).toString('base64url')}`;

export async function verificarClave(clave, guardado) {
  const [, sal, hash] = (guardado || FALSO).split('$');
  const esperado = Buffer.from(hash, 'base64url');
  const obtenido = await scrypt(clave.normalize('NFKC'), Buffer.from(sal, 'base64url'), 64, PARAMETROS);
  return crypto.timingSafeEqual(esperado, obtenido) && Boolean(guardado);
}

export const azar = () => crypto.randomBytes(32).toString('base64url');
export const huella = (valor) => crypto.createHash('sha256').update(valor).digest('hex');

export function validarAlta(usuario, clave) {
  if (typeof usuario !== 'string' || !/^[a-z0-9._-]{3,40}$/.test(usuario))
    return 'El usuario lleva de 3 a 40 caracteres: minúsculas, números, punto, guion o guion bajo.';
  if (typeof clave !== 'string' || clave.length < 10 || clave.length > 200)
    return 'La contraseña lleva de 10 a 200 caracteres.';
  if (clave.toLowerCase().includes(usuario)) return 'La contraseña no puede contener el nombre de usuario.';
  return null;
}

/** Límite simple de intentos en memoria: cada clave admite `maximo` usos por ventana. */
export function limitador(maximo, ventanaMs) {
  const usos = new Map();
  setInterval(() => {
    for (const [k, v] of usos) if (v.hasta < Date.now()) usos.delete(k);
  }, ventanaMs).unref();
  return {
    permitir(clave) {
      const actual = usos.get(clave);
      if (!actual || actual.hasta < Date.now()) {
        usos.set(clave, { cantidad: 1, hasta: Date.now() + ventanaMs });
        return true;
      }
      return ++actual.cantidad <= maximo;
    },
    olvidar: (clave) => usos.delete(clave),
  };
}
