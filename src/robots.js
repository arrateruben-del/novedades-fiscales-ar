/** Lector de robots.txt según RFC 9309: grupos, comodines, "$" y la regla más específica gana. */
export function interpretarRobots(texto) {
  const grupos = [];
  let actual = null;
  let esperandoAgentes = false;
  for (const cruda of texto.split(/\r?\n/)) {
    const linea = cruda.replace(/#.*/, '').trim();
    const corte = linea.indexOf(':');
    if (corte < 0) continue;
    const campo = linea.slice(0, corte).trim().toLowerCase();
    const valor = linea.slice(corte + 1).trim();
    if (campo === 'user-agent') {
      if (!esperandoAgentes) grupos.push((actual = { agentes: [], reglas: [], demora: 0 }));
      actual.agentes.push(valor.toLowerCase());
      esperandoAgentes = true;
    } else if (campo === 'allow' || campo === 'disallow') {
      esperandoAgentes = false;
      if (actual && valor) actual.reglas.push({ permite: campo === 'allow', ruta: valor });
    } else if (campo === 'crawl-delay') {
      esperandoAgentes = false;
      if (actual) actual.demora = Math.max(actual.demora, parseFloat(valor) || 0);
    }
  }
  return grupos;
}

const aRegExp = (ruta) => {
  const fin = ruta.endsWith('$');
  const cuerpo = (fin ? ruta.slice(0, -1) : ruta).split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
  return new RegExp(`^${cuerpo}${fin ? '$' : ''}`);
};

export function reglasPara(grupos, agente) {
  const nombre = agente.split('/')[0].toLowerCase();
  let propios = grupos.filter((g) => g.agentes.some((a) => a !== '*' && a && nombre.includes(a)));
  if (!propios.length) propios = grupos.filter((g) => g.agentes.includes('*'));
  const reglas = propios.flatMap((g) => g.reglas).map((r) => ({ ...r, patron: aRegExp(r.ruta) }));
  return {
    demora: Math.max(0, ...propios.map((g) => g.demora)),
    permite(ruta) {
      let gana = null;
      for (const r of reglas) {
        if (!r.patron.test(ruta)) continue;
        if (!gana || r.ruta.length > gana.ruta.length || (r.ruta.length === gana.ruta.length && r.permite)) gana = r;
      }
      return gana ? gana.permite : true;
    },
  };
}

export const SIN_REGLAS = { demora: 0, permite: () => true };
