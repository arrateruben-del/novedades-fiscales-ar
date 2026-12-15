import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
const si = (valor, defecto) => (valor === undefined || valor === '' ? defecto : /^(true|1|si|sí)$/i.test(valor));

export const config = {
  puerto: Number(env.PUERTO || env.PORT || 3000),
  host: env.HOST || '127.0.0.1',
  baseDatos: path.resolve(RAIZ, env.BASE_DATOS || './datos/novedades.db'),
  registroAbierto: si(env.REGISTRO_ABIERTO, false),
  cookieSegura: si(env.COOKIE_SEGURA, false),
  proxies: Number(env.PROXIES_DE_CONFIANZA || 0),
  lecturaAutomatica: si(env.LECTURA_AUTOMATICA, true),
  userAgent: env.USER_AGENT || 'NovedadesFiscalesBot/1.0',
};
