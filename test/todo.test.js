import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { after, before, describe, test } from 'node:test';
import { crearApp } from '../src/app.js';
import { abrirBase, ahora } from '../src/db.js';
import { crearDescargador, NoPermitido } from '../src/descargas.js';
import { asuntoDeNorma, FUENTES } from '../src/fuentes.js';
import { leerCsv, normasRecientes } from '../src/infoleg.js';
import { crearLector, fechaDeNota } from '../src/lector.js';
import { interpretarRobots, reglasPara } from '../src/robots.js';
import { cifrarClave } from '../src/seguridad.js';
import { clasificar, esActoDePersonal } from '../src/temas.js';
import { aFecha, recortar } from '../src/texto.js';

describe('texto y temas', () => {
  test('reconoce fechas argentinas y no inventa las que faltan', () => {
    assert.equal(aFecha('11 de diciembre de 2026'), '2026-12-11');
    assert.equal(aFecha('N° 30379 - 14/12/2026'), '2026-12-14');
    assert.equal(aFecha('20261215'), '2026-12-15');
    assert.equal(aFecha('2026-12-11 11:05:14'), '2026-12-11');
    assert.equal(aFecha('2026-12-15T02:30:00Z'), '2026-12-14'); // en Argentina todavía es el 14
    assert.equal(aFecha('Mon, 14 Dec 2026 10:01:34 +0000'), '2026-12-14');
    for (const mala of ['', null, 'ayer', '31/02/2026', '2026-13-01']) assert.equal(aFecha(mala), null);
  });

  test('separa los actos de personal de las normas', () => {
    for (const si of ['Dase por designado transitoriamente al doctor', 'Dar por finalizadas las funciones asignadas', 'Danse por asignadas, con carácter transitorio, las funciones']) assert.ok(esActoDePersonal(si), si);
    for (const no of ['Desígnanse agentes de retención del IVA', 'Redúcese con carácter transitorio la alícuota', 'Declárese homologado el acuerdo']) assert.ok(!esActoDePersonal(no), no);
    assert.ok(clasificar('Disposición 1 · DIRECCIÓN NACIONAL DE RELACIONES Y REGULACIONES DEL TRABAJO', 'Declárese homologado el acuerdo').includes('convenio'));
  });

  test('clasifica por tema', () => {
    const casos = [
      ['Ganancias: cambian las retenciones', 'ganancias'],
      ['Recategorización del Monotributo', 'monotributo'],
      ['RG 5928/2026 modifica el FAL', 'resolucion-general'],
      ['RG 5928/2026 modifica el FAL', 'reforma-laboral'],
      ['Homologan el Convenio Colectivo de Trabajo 130/75', 'convenio'],
      ['Paritarias: Comercio cerró un aumento salarial', 'paritaria'],
      ['La SRT fijó nuevos montos', 'srt'],
      ['Comisión Arbitral: prórroga SIRTAC', 'convenio-multilateral'],
      ['ARCA adelantó los vencimientos de obligaciones impositivas', 'vencimientos'],
    ];
    for (const [titulo, tema] of casos) assert.ok(clasificar(titulo).includes(tema), `${titulo} → ${tema}`);
    assert.deepEqual(clasificar('Firma de convenio con la universidad por una muestra de arte'), []);
    assert.ok(esActoDePersonal('Dase por designado transitoriamente, a partir del día 26 de febrero'));
    assert.ok(!esActoDePersonal('Declárase homologado el acuerdo salarial del convenio colectivo 130/75'));
  });

  test('recorta sin cortar palabras y saca el HTML', () => {
    assert.equal(recortar('<p>Uno &amp; dos</p>'), 'Uno & dos');
    assert.equal(recortar('hola mundo cruel', 12), 'hola mundo…');
  });
});

describe('robots.txt', () => {
  const de = (texto, agente = 'NovedadesFiscalesBot/1.0') => reglasPara(interpretarRobots(texto), agente);

  test('aplica comodines, fin de ruta y la regla más específica', () => {
    const r = de('User-agent: *\nCrawl-delay: 10\nDisallow: /*.pdf$\nDisallow: /misc/\nAllow: /misc/*.css$\nDisallow: */page/');
    assert.equal(r.demora, 10);
    assert.equal(r.permite('/norma.pdf'), false);
    assert.equal(r.permite('/norma.pdf?x=1'), true);
    assert.equal(r.permite('/misc/a.js'), false);
    assert.equal(r.permite('/misc/a.css'), true);
    assert.equal(r.permite('/tags/page/2'), false);
  });

  test('las reglas para otros bots no nos alcanzan, y las propias mandan', () => {
    assert.equal(de('User-agent: *\nDisallow:\n\nUser-agent: HTTrack\nDisallow: /').permite('/x'), true);
    assert.equal(de('User-agent: *\nAllow: /\n\nUser-agent: NovedadesFiscalesBot\nDisallow: /').permite('/x'), false);
  });
});

describe('descargas', () => {
  const armar = (rutas) => {
    const pedidos = [];
    const web = crearDescargador({
      db: abrirBase(':memory:'), userAgent: 'NovedadesFiscalesBot/1.0', demoraMinima: 0,
      fetch: async (url, { headers }) => {
        pedidos.push({ url, headers });
        const r = rutas[url];
        return r ? r(headers) : new Response('', { status: 404 });
      },
    });
    return { web, pedidos };
  };

  test('no pide lo que robots.txt prohíbe, tampoco a través de una redirección', async () => {
    const { web, pedidos } = armar({
      'https://a.test/robots.txt': () => new Response('User-agent: *\nDisallow: /segunda'),
      'https://a.test/ir': () => new Response(null, { status: 302, headers: { location: '/segunda/1' } }),
    });
    await assert.rejects(web.texto('https://a.test/segunda/1'), NoPermitido);
    await assert.rejects(web.texto('https://a.test/ir'), NoPermitido);
    assert.ok(!pedidos.some((p) => p.url.endsWith('/segunda/1')));
    assert.ok(pedidos.every((p) => p.headers['User-Agent'] === 'NovedadesFiscalesBot/1.0'));
  });

  test('si robots.txt falla por un error del servidor, no lee el sitio', async () => {
    const { web } = armar({ 'https://a.test/robots.txt': () => new Response('', { status: 503 }) });
    await assert.rejects(web.texto('https://a.test/x'), /503/);
  });

  test('si el sitio pide bajar el ritmo, no vuelve a pedirle nada por un rato', async () => {
    const { web, pedidos } = armar({ 'https://a.test/x': () => new Response('', { status: 429, headers: { 'retry-after': '120' } }) });
    await assert.rejects(web.texto('https://a.test/x'), /429/);
    const hechos = pedidos.length;
    await assert.rejects(web.texto('https://a.test/y'), /pidió esperar/);
    assert.equal(pedidos.length, hechos);
  });

  test('usa validadores y no repite contenido sin cambios', async () => {
    const { web } = armar({
      'https://a.test/x': (h) => (h['If-None-Match'] === '"1"' ? new Response(null, { status: 304 }) : new Response('hola', { headers: { etag: '"1"' } })),
    });
    const r = await web.texto('https://a.test/x', { condicional: true });
    assert.equal(r.cuerpo, 'hola');
    assert.ok(await web.texto('https://a.test/x', { condicional: true }), 'sin confirmar, se vuelve a leer');
    r.confirmar();
    assert.equal(await web.texto('https://a.test/x', { condicional: true }), null);
  });
});

describe('fuentes y lector', () => {
  test('están los 26 portales, y los que no se leen explican por qué', () => {
    assert.equal(FUENTES.length, 26);
    assert.equal(new Set(FUENTES.map((f) => f.id)).size, 26);
    assert.equal(new Set(FUENTES.map((f) => f.portal)).size, 26);
    for (const f of FUENTES) assert.ok(f.leer ? f.metodo && f.cadaMin >= 60 : f.motivo, f.id);
  });

  test('obtiene el asunto de una norma', () => {
    assert.equal(asuntoDeNorma(['Ciudad de Buenos Aires, 11/12/2026', 'VISTO el expediente', 'ARTÍCULO 1°.- Apruébase el régimen.']), 'Apruébase el régimen.');
    assert.equal(asuntoDeNorma(['Impuesto a las Ganancias. Régimen de retención.', 'Ciudad de Buenos Aires, 11/12/2026', 'VISTO']), 'Impuesto a las Ganancias. Régimen de retención.');
  });

  test('lee la fecha declarada por cada tipo de página', () => {
    assert.equal(fechaDeNota('<script type="application/ld+json">{"datePublished":"2026-12-14T19:38:00-03:00"}</script>'), '2026-12-14');
    assert.equal(fechaDeNota('<p>Publicado: 30/10/2026</p>'), '2026-10-30');
    assert.equal(fechaDeNota('<p>Nada</p>'), null);
  });

  test('CSV con comillas, comas y saltos internos', async () => {
    const filas = [];
    for await (const f of leerCsv(Readable.from(['﻿"a","b"\n"x, ', 'y","di""jo"\n"1","dos\nlíneas"'])))  filas.push(f);
    assert.deepEqual(filas, [['a', 'b'], ['x, y', 'di"jo'], ['1', 'dos\nlíneas']]);
    const csv = 'id_norma,tipo_norma,numero_norma,clase_norma,organismo_origen,fecha_boletin,titulo_resumido,texto_resumido\n7,Resolución,5919,General,ARCA,2026-11-02,IVA,TEXTO\n8,Ley,1,,X,2001-01-01,VIEJA,T\n';
    const normas = [];
    for await (const n of normasRecientes(Readable.from([csv]), '2026-09-01')) normas.push(n);
    assert.equal(normas.length, 1);
    assert.equal(normas[0].titulo, 'Resolución General 5919 · ARCA · IVA');
  });

  test('guarda sin duplicar, filtra por tema y sigue aunque una fuente falle', async () => {
    const db = abrirBase(':memory:');
    const item = (titulo, n) => ({ titulo, url: `https://a.test/${n}`, fecha: '2026-12-01' });
    const fuentes = [
      { id: 'a', general: true, cadaMin: 0, leer: async ({ emitir }) => { emitir(item('Cambios en Ganancias', 1)); emitir(item('Cambios en Ganancias', 1)); emitir(item('Ganó el local', 2)); emitir(item('Un fallo de tránsito', 3)); } },
      { id: 'b', cadaMin: 0, leer: async () => { throw new Error('caída'); } },
    ];
    const lector = crearLector({ db, web: {}, fuentes, registrar: () => {} });
    const r = await lector.leer();
    assert.deepEqual(r.map((x) => [x.nuevas, x.error]), [[1, null], [0, 'caída']]);
    assert.equal((await lector.leer())[0].nuevas, 0);
    assert.equal(db.prepare("SELECT error FROM lecturas WHERE fuente = 'b'").get().error, 'caída');
  });

  test('da por leída una página recién cuando guardó todo lo suyo', async () => {
    const db = abrirBase(':memory:');
    const pasos = [];
    const web = {
      texto: async (url) => {
        pasos.push(url);
        return { cuerpo: '<meta property="article:published_time" content="2026-12-14">', confirmar: () => pasos.push(`confirma con ${db.prepare('SELECT COUNT(*) n FROM novedades').get().n}`) };
      },
    };
    const leer = async ({ web: w, emitir }) => {
      const r = await w.texto('listado');
      emitir({ titulo: 'Ganancias', url: 'https://a.test/1' });
      r.confirmar();
    };
    await crearLector({ db, web, fuentes: [{ id: 'a', cadaMin: 0, completarFecha: true, leer }], registrar: () => {} }).leer();
    assert.deepEqual(pasos, ['listado', 'https://a.test/1', 'confirma con 1']);
    assert.equal(db.prepare('SELECT fecha FROM novedades').get().fecha, '2026-12-14');
  });

  test('lo que no trae fecha no pasa por novedad de hoy en la primera lectura', async () => {
    const db = abrirBase(':memory:');
    let titulos = ['Ganancias: archivo'];
    const fuentes = [{ id: 'a', cadaMin: 0, leer: async ({ emitir }) => titulos.forEach((titulo) => emitir({ titulo, url: `https://a.test/${titulo}` })) }];
    const lector = crearLector({ db, web: {}, fuentes, registrar: () => {} });
    await lector.leer();
    titulos = [...titulos, 'Ganancias: nueva'];
    await lector.leer();
    const filas = db.prepare('SELECT titulo, fecha, dia FROM novedades ORDER BY dia DESC, id DESC').all().map((x) => ({ ...x }));
    assert.deepEqual(filas, [
      { titulo: 'Ganancias: nueva', fecha: null, dia: aFecha(ahora()) },
      { titulo: 'Ganancias: archivo', fecha: null, dia: null },
    ]);
  });
});

describe('API', () => {
  let servidor, base, db;
  const config = { proxies: 0, cookieSegura: false, registroAbierto: false };
  const clave = 'una-clave-de-prueba';
  const pedir = (ruta, { cookie, token, metodo = 'GET', datos, cabeceras } = {}) =>
    fetch(`${base}${ruta}`, {
      method: metodo,
      headers: { ...(datos ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...cabeceras },
      body: datos && JSON.stringify(datos),
    });
  const ingresar = async (usuario) => (await pedir('/api/login', { metodo: 'POST', datos: { usuario, clave } })).headers.get('set-cookie').split(';')[0];

  before(async () => {
    db = abrirBase(':memory:');
    const hash = await cifrarClave(clave);
    for (const u of ['ana', 'beto']) db.prepare('INSERT INTO usuarios (usuario, clave_hash, creado_en) VALUES (?, ?, ?)').run(u, hash, ahora());
    const alta = db.prepare('INSERT INTO novedades (fuente, titulo, url, fecha, detectada_en, dia, texto) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const tema = db.prepare('INSERT INTO novedad_temas VALUES (?, ?)');
    [['arca', 'Ganancias uno', '2026-12-01', 'ganancias'], ['srt', 'Riesgos 100% cubiertos', '2026-12-05', 'srt'], ['cronista', 'Retención de Ganancias', null, 'ganancias']].forEach(([f, t, d, te], i) => {
      tema.run(alta.run(f, t, `https://a.test/${i}`, d, '2026-12-10T12:00:00.000Z', d ?? '2026-12-10', t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()).lastInsertRowid, te);
    });
    const lector = { leyendo: () => false, pendientes: () => [], leer: async () => [] };
    servidor = crearApp({ db, lector, config }).listen(0, '127.0.0.1');
    await new Promise((r) => servidor.once('listening', r));
    base = `http://127.0.0.1:${servidor.address().port}`;
  });
  after(() => servidor.close());

  test('sin credenciales no se accede a los datos', async () => {
    for (const r of ['novedades', 'temas', 'fuentes', 'tokens', 'yo', 'novedades/1']) assert.equal((await pedir(`/api/${r}`)).status, 401, r);
    assert.equal((await pedir('/api/actualizar', { metodo: 'POST', datos: {} })).status, 401);
    assert.equal((await pedir('/api/novedades', { token: 'nov_falso' })).status, 401);
  });

  test('no publica archivos internos', async () => {
    for (const r of ['/.env', '/.env.example', '/datos/novedades.db', '/src/app.js', '/package.json', '/assets/../.env', '/assets/%2e%2e/package.json']) assert.notEqual((await pedir(r)).status, 200, r);
    for (const r of ['/', '/privacy/', '/terms/', '/assets/app.js']) assert.equal((await pedir(r)).status, 200, r);
  });

  test('login correcto, incorrecto y cierre de sesión', async () => {
    assert.equal((await pedir('/api/login', { metodo: 'POST', datos: { usuario: 'ana', clave: 'otra-cosa-larga' } })).status, 401);
    assert.equal((await pedir('/api/login', { metodo: 'POST', datos: { usuario: 'nadie', clave } })).status, 401);
    assert.equal((await pedir('/api/login', { metodo: 'POST', datos: { usuario: ['ana'], clave: {} } })).status, 400);
    const r = await pedir('/api/login', { metodo: 'POST', datos: { usuario: 'Ana', clave } });
    assert.match(r.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
    const cookie = r.headers.get('set-cookie').split(';')[0];
    assert.deepEqual(await (await pedir('/api/yo', { cookie })).json(), { usuario: 'ana' });
    await pedir('/api/logout', { cookie, metodo: 'POST', datos: {} });
    assert.equal((await pedir('/api/yo', { cookie })).status, 401);
  });

  test('rechaza formularios de otros sitios y el registro cerrado', async () => {
    const r = await fetch(`${base}/api/login`, { method: 'POST', body: new URLSearchParams({ usuario: 'ana', clave }) });
    assert.equal(r.status, 415);
    assert.equal((await pedir('/api/registro', { metodo: 'POST', datos: { usuario: 'nuevo', clave } })).status, 403);
  });

  test('ciclo del token: crear, usar, límites, no guardarlo y revocar', async () => {
    const cookie = await ingresar('ana');
    const r = await pedir('/api/tokens', { cookie, metodo: 'POST', datos: { nombre: 'n8n', dias: 90 } });
    assert.equal(r.status, 201);
    const { id, token } = await r.json();
    assert.equal((await pedir('/api/novedades', { token })).status, 200);
    assert.equal((await pedir('/api/novedades', { cabeceras: { 'X-API-Key': token } })).status, 200);
    // Un token solo lee: no administra tokens ni dispara lecturas.
    assert.equal((await pedir('/api/tokens', { token })).status, 401);
    assert.equal((await pedir('/api/tokens', { token, metodo: 'POST', datos: { nombre: 'x' } })).status, 401);
    assert.equal((await pedir('/api/actualizar', { token, metodo: 'POST', datos: {} })).status, 401);
    const { tokens } = await (await pedir('/api/tokens', { cookie })).json();
    assert.ok(tokens[0].ultimo_uso);
    assert.ok(!JSON.stringify([tokens, db.prepare('SELECT * FROM tokens').all()]).includes(token));
    // Otra cuenta no puede verlo ni revocarlo.
    const otra = await ingresar('beto');
    assert.equal((await (await pedir('/api/tokens', { cookie: otra })).json()).tokens.length, 0);
    assert.equal((await pedir(`/api/tokens/${id}`, { cookie: otra, metodo: 'DELETE' })).status, 404);
    assert.equal((await pedir(`/api/tokens/${id}`, { cookie, metodo: 'DELETE' })).status, 200);
    assert.equal((await pedir('/api/novedades', { token })).status, 401);
  });

  test('un token vencido no sirve', async () => {
    const cookie = await ingresar('beto');
    const { id, token } = await (await pedir('/api/tokens', { cookie, metodo: 'POST', datos: { nombre: 'viejo', dias: 1 } })).json();
    db.prepare("UPDATE tokens SET expira_en = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(id);
    assert.equal((await pedir('/api/novedades', { token })).status, 401);
  });

  test('filtros, búsqueda, cursor y errores', async () => {
    const cookie = await ingresar('ana');
    const buscar = async (q) => (await pedir(`/api/novedades?${q}`, { cookie })).json();
    assert.equal((await buscar('')).total, 3);
    assert.equal((await buscar('tema=ganancias')).total, 2);
    assert.equal((await buscar('tema=ganancias,srt')).total, 3);
    assert.equal((await buscar('tema=ganancias&tema=srt')).total, 3);
    assert.equal((await buscar('area=laboral')).total, 1);
    assert.equal((await buscar('fuente=arca')).total, 1);
    assert.equal((await buscar('q=RETENCIÓN')).total, 1);
    assert.equal((await buscar('q=100%25')).total, 1);
    assert.equal((await buscar("q=' OR 1=1 --")).total, 0);
    assert.equal((await buscar('desde=2026-12-05')).total, 2); // la que no tiene fecha usa la de detección
    assert.equal((await buscar('hasta=2026-12-01')).total, 1);
    const tanda = await buscar('despues_de=1&limite=1');
    assert.deepEqual([tanda.novedades[0].id, tanda.ultimo_id], [2, 2]);
    assert.deepEqual([(await buscar('despues_de=3')).total, (await buscar('despues_de=3')).ultimo_id], [0, 3]);
    for (const q of ['tema=nada', 'fuente=nada', 'area=x', 'limite=0', 'limite=abc', 'desde=ayer', 'desde=2026-02-31', 'pagina=-1'])
      assert.equal((await pedir(`/api/novedades?${q}`, { cookie })).status, 400, q);
  });

  test('corta la fuerza bruta contra una cuenta', async () => {
    let ultimo;
    for (let i = 0; i < 9; i++) ultimo = await pedir('/api/login', { metodo: 'POST', datos: { usuario: 'victima', clave: `intento-numero-${i}` } });
    assert.equal(ultimo.status, 429);
  });
});
