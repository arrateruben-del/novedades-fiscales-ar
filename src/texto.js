import * as cheerio from 'cheerio';

/** Saca etiquetas, entidades y espacios repetidos. */
export function limpiar(html) {
  if (!html) return '';
  const texto = /[<&]/.test(html) ? cheerio.load(`<body>${html}</body>`)('body').text() : html;
  return texto.replace(/\s+/g, ' ').trim();
}

/** Minúsculas y sin tildes, para comparar y buscar. */
export const normalizar = (t) =>
  (t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

export function recortar(texto, largo = 320) {
  const t = limpiar(texto);
  if (t.length <= largo) return t;
  return `${t.slice(0, t.lastIndexOf(' ', largo) || largo).replace(/[\s,.;:]+$/, '')}…`;
}

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const dia = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
const armar = (a, m, d) => {
  const iso = `${a}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const f = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(f.getTime()) && f.toISOString().startsWith(iso) ? iso : null;
};

/** Devuelve AAAA-MM-DD en hora argentina, o null si no se reconoce una fecha. Nunca inventa. */
export function aFecha(valor) {
  const t = limpiar(String(valor ?? ''));
  if (!t) return null;
  let m;
  if ((m = t.match(/^(\d{4})-(\d{2})-(\d{2})(?: |$)/))) return armar(m[1], m[2], m[3]);
  if ((m = t.match(/^(\d{4})(\d{2})(\d{2})$/))) return armar(m[1], m[2], m[3]);
  if ((m = t.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/))) return armar(m[3], m[2], m[1]);
  if ((m = normalizar(t).match(/\b(\d{1,2}) de ([a-z]+) (?:de |del )?(\d{4})\b/))) {
    const mes = MESES.indexOf(m[2] === 'setiembre' ? 'septiembre' : m[2]);
    return mes < 0 ? null : armar(m[3], mes + 1, m[1]);
  }
  if (/^\d{4}-\d{2}-\d{2}T|^[A-Z][a-z]{2}, \d/.test(t)) {
    const f = new Date(t);
    if (!Number.isNaN(f.getTime())) return dia.format(f);
  }
  return null;
}
