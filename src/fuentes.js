import { Readable } from 'node:stream';
import * as cheerio from 'cheerio';
import { aFecha, limpiar } from './texto.js';
import { leerCsv, leerInfoleg } from './infoleg.js';

const absoluta = (href, base) => {
  try {
    const u = new URL(href.trim(), base);
    u.hash = '';
    return /^https?:$/.test(u.protocol) ? u.href : null;
  } catch {
    return null;
  }
};

/** Baja una página o XML y lo entrega ya interpretado; null si el sitio avisa que no cambió. */
async function abrir(web, url, opciones = {}) {
  const r = await web.texto(url, { condicional: true, ...opciones });
  return r && { $: cheerio.load(r.cuerpo, { xml: Boolean(opciones.xml) }), confirmar: r.confirmar };
}

/** Sitemap de noticias (formato Google News). */
const sitemapNoticias = (url, acepta = () => true) => async ({ web, emitir }) => {
  const d = await abrir(web, url, { xml: true });
  if (!d) return;
  d.$('url').each((_, el) => {
    const nodo = d.$(el);
    const enlace = absoluta(nodo.find('loc').first().text(), url);
    const titulo = limpiar(nodo.find('news\\:title').text());
    if (!enlace || !titulo || !acepta(enlace)) return;
    emitir({ titulo, url: enlace, fecha: aFecha(nodo.find('news\\:publication_date').text()), claves: limpiar(nodo.find('news\\:keywords').text()) });
  });
  d.confirmar();
};

/** Feed RSS 2.0. */
const rss = (url, opciones = {}) => async ({ web, emitir }) => {
  const d = await abrir(web, url, { xml: true, ...opciones });
  if (!d) return;
  d.$('item').each((_, el) => {
    const nodo = d.$(el);
    const enlace = absoluta(nodo.find('link').first().text(), url);
    const titulo = limpiar(nodo.find('title').first().text());
    if (enlace && titulo)
      emitir({ titulo, url: enlace, resumen: nodo.children('description').text(), fecha: aFecha(nodo.find('pubDate').text()) });
  });
  d.confirmar();
};

/**
 * Listado en HTML. `fila` elige cada novedad y `datos` extrae sus campos.
 * Si no aparece ninguna fila se informa el error: significa que el portal cambió su diseño.
 */
const listado = (url, { fila, datos, charset }) => async ({ web, emitir }) => {
  const d = await abrir(web, url, { charset });
  if (!d) return;
  let filas = 0;
  for (const el of d.$(fila).toArray()) {
    const item = datos(d.$(el));
    const enlace = item.href && absoluta(item.href, url);
    const titulo = limpiar(item.titulo);
    if (!enlace || titulo.length < 8) continue;
    filas++;
    emitir({ titulo, url: enlace, resumen: item.resumen, fecha: aFecha(item.fecha) });
  }
  if (!filas) throw new Error('La página respondió, pero no se reconoció ninguna novedad: puede haber cambiado su diseño');
  d.confirmar();
};

const enlaceTitulo = (a) => ({ href: a.attr('href'), titulo: a.text() });

const ambito = (ruta) =>
  listado(`https://www.ambito.com/${ruta}`, { fila: 'article.news-article h2.news-article__title > a', datos: enlaceTitulo });

/** Áreas de argentina.gob.ar: tarjetas de noticias con fecha. */
const argentinaGobAr = (ruta) =>
  listado(`https://www.argentina.gob.ar/${ruta}`, {
    fila: 'a.panel[href*="/noticias/"]',
    datos: (a) => ({ href: a.attr('href'), titulo: a.find('h3').text(), fecha: a.find('time').attr('datetime') }),
  });

/** El asunto de una norma: el párrafo previo al VISTO o, si no tiene, el artículo 1°. */
export function asuntoDeNorma(parrafos) {
  const visto = parrafos.findIndex((p) => /^VISTO/i.test(p));
  const previo = parrafos
    .slice(0, Math.max(0, visto))
    .find((p) => p.length > 25 && !/^(ciudad (aut[oó]noma )?de buenos aires|buenos aires,)/i.test(p) && !/^[A-Z]{3,}-\d{4}-/.test(p));
  const articulo = parrafos.find((p) => /^ART[IÍ]CULO 1\b/i.test(p))?.replace(/^ART[IÍ]CULO 1\s*[°º]?\s*[.\-–—]*\s*/i, '');
  return previo || articulo || '';
}

// Solo los organismos que dictan normas impositivas o laborales: el resto no se abre.
const ORGANISMOS = /recaudaci[oó]n y control aduanero$|trabajo|seguridad social|capital humano$|comisi[oó]n arbitral|consejo nacional del empleo|ministerio de econom[ií]a$|secretar[ií]a de hacienda|poder ejecutivo|impuestos?|anses/i;

async function leerBoletinNacional({ web, emitir, yaVista, marcarVista }) {
  const url = 'https://www.boletinoficial.gob.ar/seccion/primera';
  const d = await abrir(web, url, { condicional: false });
  const avisos = d.$('a[href^="/detalleAviso/primera/"]:has(.linea-aviso)').toArray().map((el) => {
    const a = d.$(el);
    return {
      href: absoluta(a.attr('href'), url),
      organismo: limpiar(a.find('.item').first().text()),
      norma: limpiar(a.find('.item-detalle').first().text()),
    };
  });
  if (!avisos.length) throw new Error('El Boletín respondió, pero no se reconoció ningún aviso: puede haber cambiado su diseño');
  for (const aviso of avisos) {
    const esLey = /^(ley|decreto)/i.test(aviso.norma) || /^(ley|decreto)/i.test(aviso.organismo);
    if (/^aviso oficial/i.test(aviso.norma) || !(esLey || ORGANISMOS.test(aviso.organismo)) || yaVista(aviso.href)) continue;
    const detalle = await abrir(web, aviso.href, { condicional: false });
    const cuerpo = detalle.$('#cuerpoDetalleAviso');
    cuerpo.find('style, script').remove();
    const parrafos = cuerpo.find('p').toArray().map((p) => limpiar(detalle.$(p).text())).filter(Boolean);
    emitir({
      titulo: [aviso.norma, aviso.organismo].filter(Boolean).join(' · '),
      url: aviso.href,
      fecha: aFecha(aviso.href.match(/\/(\d{8})(?:$|\?)/)?.[1]),
      resumen: asuntoDeNorma(parrafos),
    });
    marcarVista(aviso.href);
  }
}

const asegurarLista = (v) => (Array.isArray(v) ? v : v ? [v] : []);

async function leerSaij({ web, emitir }) {
  const filtro = encodeURIComponent('Total|Organismo/ARCA');
  const r = await web.texto(`https://www.saij.gob.ar/busqueda?o=0&p=30&f=${filtro}&s=fecha-rango%7CDESC&v=colapsada`);
  const lista = JSON.parse(r.cuerpo).searchResults?.documentResultList;
  if (!lista?.length) throw new Error('SAIJ respondió sin resultados');
  for (const fila of lista) {
    const { metadata, content } = JSON.parse(fila.documentAbstract).document;
    const norma = [content['tipo-norma']?.texto, content.numero ?? content.nro_norma].filter(Boolean).join(' ');
    const asunto = limpiar(content.titulo_noticia || content.titulo_1 || content.asunto);
    if (!asunto) continue;
    const ruta = metadata['friendly-url']?.description;
    const terminos = asegurarLista(content.descriptores?.descriptor).map((x) => x.elegido?.termino).filter(Boolean);
    emitir({
      titulo: [norma && `${norma} · ARCA`, asunto].filter(Boolean).join(' · '),
      url: `https://www.saij.gob.ar/${ruta ? `${ruta}/` : ''}${metadata.uuid}`,
      fecha: aFecha(content.fecha),
      resumen: content.sintesis || terminos.join(', '),
    });
  }
}

async function leerComarb({ web, emitir }) {
  const base = 'https://www.ca.gob.ar/resoluciones-comarb';
  // El índice por año está en el HTML, pero no siempre como enlaces: se busca la ruta en todo el documento.
  const indice = await web.texto(base);
  const ultimo = [...indice.cuerpo.matchAll(/\/resoluciones-comarb\/category\/\d+-(20\d{2})\b/g)]
    .map(([href, anio]) => ({ href, anio: Number(anio) }))
    .sort((a, b) => b.anio - a.anio)[0];
  if (!ultimo) throw new Error('No se encontró el índice anual de resoluciones de COMARB');
  await listado(absoluta(ultimo.href, base), {
    fila: 'a.jd_download_url',
    datos: (a) => ({ href: a.attr('href'), titulo: `Comisión Arbitral ${ultimo.anio} · ${a.text()}` }),
  })({ web, emitir });
}

async function leerBoletinBonaerense({ web, emitir }) {
  const url = 'https://boletinoficial.gba.gob.ar/';
  const d = await abrir(web, url, { condicional: false });
  const edicion = limpiar(d.$('.last-bulletin strong').first().text());
  const fecha = aFecha(edicion);
  if (!fecha) throw new Error('No se reconoció la última edición del Boletín bonaerense');
  d.$('a[href^="/secciones/"]').each((_, el) => {
    const a = d.$(el);
    const seccion = limpiar(a.text());
    if (seccion) emitir({ titulo: `Boletín Oficial PBA ${edicion} · Sección ${seccion}`, url: absoluta(a.attr('href'), url), fecha });
  });
}

/** El TFN publica sus sentencias en una planilla abierta que su propia página muestra como tabla. */
async function leerTfn(ctx) {
  await argentinaGobAr('tribunalfiscal')(ctx);
  const planilla = 'https://docs.google.com/spreadsheets/d/1ujG9KKl7KmFTcU8lgRw_61M-khSPLP1Gk-ACmOLTp8Q/gviz/tq?tqx=out:csv';
  const r = await ctx.web.texto(planilla);
  const sentencias = [];
  for await (const [dia, sala, expediente, caratula, voces, enlace] of leerCsv(Readable.from([r.cuerpo]))) {
    const url = /^https?:/.test(enlace || '') && absoluta(enlace, planilla);
    const fecha = aFecha(dia);
    if (url && fecha) sentencias.push({ fecha, sala, expediente, caratula, voces, url });
  }
  if (!sentencias.length) throw new Error('La planilla de sentencias del Tribunal no se pudo interpretar');
  sentencias.sort((a, b) => b.fecha.localeCompare(a.fecha));
  for (const s of sentencias.slice(0, 60))
    ctx.emitir({ titulo: `TFN, Sala ${limpiar(s.sala)} · ${limpiar(s.caratula)}`, resumen: `${limpiar(s.voces)} (${limpiar(s.expediente)})`, url: s.url, fecha: s.fecha });
}

async function leerArca({ web, emitir }) {
  const url = 'https://servicioscf.afip.gob.ar/publico/sitio/contenido/novedad/listadoxml.aspx';
  const d = await abrir(web, url, { xml: true });
  if (!d) return;
  d.$('item').each((_, el) => {
    const n = d.$(el);
    emitir({ titulo: limpiar(n.find('titulo').text()), url: absoluta(n.find('link').text(), url) });
  });
  d.confirmar();
}

/**
 * Catálogo de los 26 portales.
 * - `leer`: cómo se obtiene. Sin `leer`, la fuente no se consulta y `motivo` explica por qué.
 * - `general`: portal de contenido general; se guarda solo lo que coincide con algún tema impositivo o laboral.
 * - `sinPersonal`: descarta designaciones y renuncias de personal.
 * - `temasFijos`: temas que valen para todo lo que publica la fuente.
 * - `completarFecha`: el listado no trae fecha y se busca en la página de cada nota (una sola vez).
 * - `cadaMin`: minutos mínimos entre lecturas.
 */
export const FUENTES = [
  {
    id: 'ambito-novedades-fiscales', nombre: 'Ámbito · Novedades fiscales', tipo: 'medios', portal: 'https://www.ambito.com/novedades-fiscales',
    metodo: 'Listado HTML de la sección', temasFijos: ['impuestos'], completarFecha: true, cadaMin: 60,
    leer: ambito('novedades-fiscales'),
  },
  {
    id: 'ambito-impuestos', nombre: 'Ámbito · Impuesto', tipo: 'medios', portal: 'https://www.ambito.com/impuesto-a5128744',
    metodo: 'Sitemap de noticias y listado HTML', general: true, completarFecha: true, cadaMin: 60,
    aclaracion: 'Suma lo que aparezca en el sitemap general de Ámbito y coincida con algún tema.',
    leer: async (ctx) => {
      await sitemapNoticias('https://www.ambito.com/sitemap-news.xml', (u) => !u.includes('/novedades-fiscales/'))(ctx);
      await ambito('impuesto-a5128744')(ctx);
    },
  },
  {
    id: 'el-economista', nombre: 'El Economista', tipo: 'medios', portal: 'https://eleconomista.com.ar/tags/impuestos-t853',
    metodo: 'Sitemap de noticias y listado HTML', general: true, cadaMin: 60,
    aclaracion: 'Las notas tomadas del listado no informan fecha de publicación.',
    leer: async (ctx) => {
      await sitemapNoticias('https://eleconomista.com.ar/sitemapNews.xml')(ctx);
      await listado('https://eleconomista.com.ar/tags/impuestos-t853', { fila: 'article.noti-box h2.tit a', datos: (a) => ({ href: a.attr('href'), titulo: a.attr('title') || a.text() }) })(ctx);
    },
  },
  {
    id: 'iprofesional', nombre: 'iProfesional · Impuestos', tipo: 'medios', portal: 'https://www.iprofesional.com/impuestos',
    metodo: 'Sitemap de noticias de la sección', temasFijos: ['impuestos'], cadaMin: 60,
    leer: sitemapNoticias('https://www.iprofesional.com/sitemap-news.impuestos.xml'),
  },
  {
    id: 'cronista', nombre: 'El Cronista', tipo: 'medios', portal: 'https://www.cronista.com/fiscal/',
    metodo: 'Feed RSS de noticias', general: true, cadaMin: 60,
    aclaracion: 'La sección /fiscal/ solo muestra notas viejas; se lee el feed general y se filtra por tema.',
    leer: rss('https://www.cronista.com/arc/outboundfeeds/google-news-feed/'),
  },
  {
    id: 'bae-negocios', nombre: 'BAE Negocios', tipo: 'medios', portal: 'https://www.baenegocios.com/',
    metodo: 'Listado HTML de Economía', general: true, completarFecha: true, cadaMin: 120,
    aclaracion: 'No tiene sitemap ni RSS.',
    leer: listado('https://www.baenegocios.com/economia/', {
      fila: 'article.item.news', charset: 'windows-1252',
      datos: (n) => ({ href: n.find('a[href]').first().attr('href'), titulo: n.find('.title').first().text() || n.find('img[alt]').first().attr('alt') }),
    }),
  },
  {
    id: 'tributum', nombre: 'Tributum', tipo: 'medios', portal: 'https://tributum.news/',
    metodo: 'Feed RSS', cadaMin: 240, horarioUtc: [3, 12],
    aclaracion: 'Se lee solo en la ventana horaria que pide su robots.txt (0 a 9 h de Argentina), con 60 segundos entre pedidos.',
    leer: rss('https://tributum.news/feed/', { demora: 60 }),
  },
  {
    id: 'fiscal-com-ar', nombre: 'Fiscal.com.ar', tipo: 'medios', portal: 'https://www.fiscal.com.ar/',
    motivo: 'Sus términos de uso prohíben el scraping automatizado, aunque robots.txt lo permita. Hace falta la autorización del sitio.',
  },
  {
    id: 'boletin-pba', nombre: 'Boletín Oficial de la Provincia de Buenos Aires', tipo: 'normas', portal: 'https://boletinoficial.gba.gob.ar/',
    metodo: 'HTML de la última edición', parcial: true, temasFijos: ['boletin-oficial'], cadaMin: 360,
    aclaracion: 'El contenido se publica solo en PDF: se avisa cada edición con el enlace a sus secciones, sin detalle por norma.',
    leer: leerBoletinBonaerense,
  },
  {
    id: 'boletin-nacional', nombre: 'Boletín Oficial de la República Argentina', tipo: 'normas', portal: 'https://www.boletinoficial.gob.ar/',
    metodo: 'HTML de la primera sección', sinPersonal: true, cadaMin: 180,
    aclaracion: 'Solo normas de organismos con competencia impositiva o laboral. La segunda sección no se lee.',
    leer: leerBoletinNacional,
  },
  {
    id: 'infoleg', nombre: 'Infoleg', tipo: 'normas', portal: 'https://www.infoleg.gob.ar/',
    metodo: 'Dataset abierto de datos.jus.gob.ar', sinPersonal: true, cadaMin: 1440,
    aclaracion: 'El dataset se actualiza cada varias semanas, no a diario. Se guardan los últimos 120 días.',
    leer: leerInfoleg,
  },
  {
    id: 'biblioteca-arca', nombre: 'Biblioteca Electrónica de ARCA', tipo: 'normas', portal: 'https://biblioteca.afip.gob.ar/search/query/index.aspx',
    motivo: 'Es un buscador por formulario, sin listado de novedades ni feed, y su robots.txt redirige a una página de error. Las Resoluciones Generales se cubren con el Boletín Oficial, SAIJ e Infoleg.',
  },
  {
    id: 'arca', nombre: 'ARCA (ex AFIP) · Novedades', tipo: 'organismos', portal: 'https://www.afip.gob.ar/genericos/micrositios/',
    metodo: 'XML público de novedades', temasFijos: ['arca'], completarFecha: true, cadaMin: 120,
    aclaracion: 'El enlace original es un índice fijo de micrositios. Se lee el XML de novedades destacadas que usa la portada de ARCA.',
    leer: leerArca,
  },
  {
    id: 'comarb', nombre: 'Comisión Arbitral (COMARB)', tipo: 'organismos', portal: 'https://www.ca.gob.ar/',
    metodo: 'HTML de resoluciones del año', temasFijos: ['convenio-multilateral'], cadaMin: 720,
    aclaracion: 'El listado no informa la fecha de cada resolución.',
    leer: leerComarb,
  },
  {
    id: 'arba', nombre: 'ARBA', tipo: 'organismos', portal: 'https://web.arba.gov.ar/biblioteca-legal',
    metodo: 'Listado HTML de noticias', temasFijos: ['provinciales'], completarFecha: true, cadaMin: 180,
    aclaracion: 'La Biblioteca Legal es un índice fijo; las novedades salen de la sección Noticias del mismo sitio.',
    leer: listado('https://web.arba.gov.ar/noticias', { fila: '.c-card__body h3 a', datos: enlaceTitulo }),
  },
  {
    id: 'trabajo', nombre: 'Secretaría de Trabajo', tipo: 'organismos', portal: 'https://www.argentina.gob.ar/capital-humano/trabajo',
    metodo: 'HTML de noticias del área', temasFijos: ['empleo'], cadaMin: 240, leer: argentinaGobAr('capital-humano/trabajo'),
  },
  {
    id: 'gba', nombre: 'Gobierno de la Provincia de Buenos Aires', tipo: 'organismos', portal: 'https://www.gba.gob.ar/historialdenoticias2021?type_1=All&combine=',
    metodo: 'Listado HTML de noticias', general: true, completarFecha: true, cadaMin: 180,
    leer: listado('https://www.gba.gob.ar/historialdenoticias2021?type_1=All&combine=', {
      fila: '[typeof~="sioc:Item"]',
      datos: (n) => ({ ...enlaceTitulo(n.find('h2 a').first()), resumen: n.find('.field-type-text-with-summary').first().text() }),
    }),
  },
  {
    id: 'anses', nombre: 'ANSES · Actos administrativos', tipo: 'organismos', portal: 'https://www.anses.gob.ar/transparencia/toda-la-informacion-sobre-transparencia/actos-administrativos',
    motivo: 'El sitio bloquea los lectores automáticos con un sistema anti-bots (respuesta 403) y eso no se evade. Las normas de ANSES que salen en el Boletín Oficial llegan por esa fuente y por Infoleg.',
  },
  {
    id: 'srt', nombre: 'Superintendencia de Riesgos del Trabajo', tipo: 'organismos', portal: 'https://www.argentina.gob.ar/srt',
    metodo: 'HTML de noticias del área', temasFijos: ['srt'], cadaMin: 240, leer: argentinaGobAr('srt'),
  },
  {
    id: 'csjn', nombre: 'Corte Suprema de Justicia de la Nación', tipo: 'jurisprudencia', portal: 'https://www.csjn.gov.ar/',
    metodo: 'HTML de novedades de la portada', cadaMin: 240,
    aclaracion: 'Solo los avisos en HTML. Los fallos en PDF no se abren.',
    leer: listado('https://www.csjn.gov.ar/', {
      fila: 'a[href^="/novedades/detalle/"]',
      datos: (a) => ({ href: a.attr('href'), titulo: a.find('h6').first().text(), fecha: a.find('p').first().text(), resumen: a.find('h6').first().next('p').text() }),
    }),
  },
  {
    id: 'scba', nombre: 'Suprema Corte de Buenos Aires', tipo: 'jurisprudencia', portal: 'https://www.scba.gov.ar/',
    metodo: 'HTML de Actualidad', cadaMin: 240,
    aclaracion: 'El sitio no informa la fecha de las notas.',
    leer: listado('https://www.scba.gov.ar/actualidad.asp', {
      fila: '#scba-resultados a:has(h6)', charset: 'windows-1252',
      datos: (a) => {
        const titulo = a.find('h6').first();
        const volanta = limpiar(titulo.find('font').text());
        titulo.find('font').remove();
        return { href: a.attr('href'), titulo: [volanta, limpiar(titulo.text())].filter(Boolean).join(' · '), resumen: a.find('p.justify').first().text() };
      },
    }),
  },
  {
    id: 'tfn', nombre: 'Tribunal Fiscal de la Nación', tipo: 'jurisprudencia', portal: 'https://www.argentina.gob.ar/tribunalfiscal',
    metodo: 'HTML de noticias y planilla pública de sentencias', temasFijos: ['impuestos', 'jurisprudencia'], cadaMin: 720,
    aclaracion: 'Las sentencias salen de la planilla abierta que el Tribunal muestra en su página, con la demora que tenga su carga.',
    leer: leerTfn,
  },
  {
    id: 'jusbaires', nombre: 'Consejo de la Magistratura CABA', tipo: 'jurisprudencia', portal: 'https://consejo.jusbaires.gob.ar/institucional/jurisdiccion/fuero-contencioso-administrativo-y-tributario/',
    metodo: 'HTML de novedades', cadaMin: 720,
    aclaracion: 'La página del fuero es institucional y fija; se leen las novedades del mismo sitio.',
    leer: listado('https://consejo.jusbaires.gob.ar/novedades/', {
      fila: 'a.post-card', datos: (a) => ({ href: a.attr('href'), titulo: a.find('h3').text(), fecha: a.find('span').last().text() }),
    }),
  },
  {
    id: 'saij', nombre: 'SAIJ · Normas y novedades de ARCA', tipo: 'normas', portal: 'https://www.saij.gob.ar/',
    metodo: 'JSON público del buscador', temasFijos: ['arca'], cadaMin: 360, leer: leerSaij,
  },
  {
    id: 'pjn', nombre: 'Poder Judicial de la Nación', tipo: 'jurisprudencia', portal: 'https://www.pjn.gov.ar/',
    motivo: 'La página es una aplicación sin contenido en el HTML, sin feed ni API documentada; sus novedades salen de un servicio interno que no está ofrecido para terceros.',
  },
  {
    id: 'checkpoint', nombre: 'Checkpoint · La Ley', tipo: 'jurisprudencia', portal: 'https://www.checkpoint.laleyonline.com.ar/maf/api/widgetshomepage?area-of-interest=laleyfiscal',
    motivo: 'Es un servicio por suscripción: el enlace redirige al inicio de sesión. No se lee contenido pago.',
  },
];
