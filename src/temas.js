import { normalizar } from './texto.js';

/**
 * Temas del menú. Las expresiones se prueban contra el título y el resumen,
 * ya en minúsculas y sin tildes. Para sumar un tema alcanza con agregar una línea.
 */
export const TEMAS = [
  { id: 'ganancias', nombre: 'Ganancias', area: 'impositivo', patron: /\bganancias\b(?! de capital)/ },
  { id: 'monotributo', nombre: 'Monotributo', area: 'impositivo', patron: /\bmonotribut|regimen simplificado para pequenos|pequenos contribuyentes/ },
  { id: 'iva', nombre: 'IVA', area: 'impositivo', patron: /\biva\b|valor agregado/ },
  { id: 'ingresos-brutos', nombre: 'Ingresos Brutos', area: 'impositivo', patron: /ingresos brutos|\biibb\b|\bsircreb\b|\bsirtac\b|\bsircar\b|\bsifere\b/ },
  { id: 'bienes-personales', nombre: 'Bienes Personales', area: 'impositivo', patron: /bienes personales/ },
  { id: 'facturacion', nombre: 'Facturación', area: 'impositivo', patron: /factura(s)? (electronica|de credito|apocrifa)|facturacion|facturador|controlador(es)? fiscal/ },
  { id: 'resolucion-general', nombre: 'Resoluciones Generales', area: 'impositivo', patron: /\brg\.? ?(n[°º.]? ?)?\d|\b(resolucion(es)?|res\.?) (general(es)?|gral\.?)\b/ },
  { id: 'vencimientos', nombre: 'Vencimientos', area: 'impositivo', patron: /\bvenc(e|en|imientos?)\b.*(impuest|impositiv|fiscal|tributari|ddjj|declaracion|arca|arba|afip|agip|patente|monotribut|anticipo|sircar|sifere|cuit)|(impuest|impositiv|tributari|ddjj|declaracion(es)? jurada|\barca\b|\barba\b|sircar).*\bvenc(e|en|imientos?)\b|calendario (fiscal|impositivo|de vencimientos)|(ddjj|declaracion(es)? jurada(s)?).*(prorrog|venc|plazo)/ },
  { id: 'planes-de-pago', nombre: 'Planes de pago y moratorias', area: 'impositivo', patron: /moratoria|plan(es)? (de facilidades )?de pago|facilidades de pago|regulariza(r|cion|ron)?.{0,30}deuda|blanqueo|regularizacion de activos/ },
  { id: 'arca', nombre: 'ARCA (ex AFIP)', area: 'impositivo', patron: /\b(arca|afip)\b|agencia de recaudacion y control aduanero/ },
  { id: 'provinciales', nombre: 'Impuestos provinciales y municipales', area: 'impositivo', patron: /\b(arba|agip)\b|impuesto (inmobiliario|automotor|de sellos)|\bpatentes?\b.{0,40}(auto|vehiculo|pag|descuento|arba|impuesto|cuota)|tasas? municipal|ley impositiva/ },
  { id: 'convenio-multilateral', nombre: 'Convenio Multilateral', area: 'impositivo', patron: /convenio multilateral|\bcomarb\b|comision arbitral|comision plenaria|padron federal/ },
  { id: 'penal-tributario', nombre: 'Penal tributario', area: 'impositivo', patron: /penal(idad)? tributari|evasion (fiscal|impositiva|tributaria|agravada)|inocencia fiscal|lavado de (activos|dinero)/ },
  { id: 'impuestos', nombre: 'Impuestos en general', area: 'impositivo', patron: /\bimpuestos?\b|\bimpositiv|\btributari|\btributos?\b|presion fiscal|\bretencion(es)? (de|del|impositiva|iva)|\bpercepcion(es)? (de|del) (iva|ganancias|arca|impuesto)/ },
  { id: 'convenio', nombre: 'Convenio colectivo', area: 'laboral', patron: /convenios? colectivos?|\bcct\b|convenci(on|ones) colectivas?|negociacion(es)? colectiva|relaciones y regulaciones del trabajo/ },
  { id: 'paritaria', nombre: 'Paritarias', area: 'laboral', patron: /paritari|(acuerdo|aumento|incremento|recomposicion|escalas?) salarial|aumento de (sueldos?|salarios?)|salario minimo/ },
  { id: 'reforma-laboral', nombre: 'Reforma laboral', area: 'laboral', patron: /reforma laboral|modernizacion laboral|fondo de (asistencia|cese) laboral|\bfal\b|\brifl\b|ley 27\.?802/ },
  { id: 'srt', nombre: 'SRT y riesgos del trabajo', area: 'laboral', patron: /\bsrt\b|riesgos (del|de) trabajo|\bart\b(?!\.| \d)|accidentes? (de trabajo|laboral)|enfermedad(es)? profesional|comision(es)? medicas?/ },
  { id: 'empleo', nombre: 'Empleo y cargas sociales', area: 'laboral', patron: /cargas sociales|contribuciones patronales|simplificacion registral|empleo (registrado|no registrado|en negro)|trabajo (registrado|no registrado|en negro)|empleadores|\bindemnizacion(es)?\b.{0,40}(despido|laboral|trabaj|empleo)|\bdespidos?\b|\baguinaldos?\b|\bsueldos?\b|formulario 931|\bf\.? ?931\b|contrato de trabajo|derecho laboral|derecho del trabajo/ },
  { id: 'casas-particulares', nombre: 'Casas particulares', area: 'laboral', patron: /casas particulares|(empleadas?|servicio|personal|trabajadoras?) domestic/ },
  { id: 'jubilaciones', nombre: 'Jubilaciones y ANSES', area: 'laboral', patron: /\banses\b|jubilacion|jubilad|jubilarse|haber(es)? previsional|prevision social|moratoria previsional/ },
  { id: 'jurisprudencia', nombre: 'Jurisprudencia y tribunales', area: 'general', patron: /\bfallos?\b|\bsentencias?\b|jurisprudencia|\bacordadas?\b|feria judicial|tribunal fiscal/ },
  { id: 'boletin-oficial', nombre: 'Boletín Oficial', area: 'general', patron: /boletin oficial/ },
];

const porId = new Map(TEMAS.map((t) => [t.id, t]));
export const existeTema = (id) => porId.has(id);
export const esImpositivoOLaboral = (id) => porId.get(id)?.area !== 'general';

/** Designaciones, renuncias y traslados de personal: citan convenios colectivos, pero no son novedades. */
export function esActoDePersonal(texto) {
  const inicio = normalizar(texto).slice(0, 400);
  // "Desígnanse agentes de retención" es una norma impositiva, no un nombramiento.
  if (/agentes? de (retencion|percepcion|recaudacion|informacion)/.test(inicio)) return false;
  return /\bdesignad[oa]s?\b|\bdesignan?se\b|\bdesignacion(es)?\b|\brenuncia\b|asignad[oa]s?,? con caracter transitorio|asignacion transitoria|finalizad[oa]s? las funciones|\btraslad[oa]se\b|planta permanente/.test(inicio);
}

export function clasificar(...partes) {
  const texto = normalizar(partes.filter(Boolean).join(' . '));
  return TEMAS.filter((t) => t.patron.test(texto)).map((t) => t.id);
}
