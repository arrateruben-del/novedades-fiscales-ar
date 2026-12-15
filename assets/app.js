const $ = (id) => document.getElementById(id);
const VISTAS = ['acceso', 'novedades', 'fuentes', 'tokens'];
const AREAS = [['impositivo', 'Impositivo'], ['laboral', 'Laboral'], ['general', 'Normas y fallos']];
const estado = { temas: [], elegidos: new Set(), pagina: 1, pedido: 0, registrando: false };

/** Crea un elemento. Los textos entran siempre como texto, nunca como HTML. */
function el(etiqueta, atributos = {}, ...hijos) {
  const nodo = document.createElement(etiqueta);
  for (const [k, v] of Object.entries(atributos)) {
    if (k.startsWith('on')) nodo.addEventListener(k.slice(2), v);
    else if (v !== null && v !== undefined && v !== false) nodo.setAttribute(k, v);
  }
  nodo.append(...hijos.filter((h) => h !== null && h !== undefined && h !== ''));
  return nodo;
}

async function api(ruta, { metodo = 'GET', datos } = {}) {
  const r = await fetch(`api/${ruta}`, {
    method: metodo,
    headers: metodo === 'POST' ? { 'Content-Type': 'application/json' } : {},
    body: metodo === 'POST' ? JSON.stringify(datos ?? {}) : undefined,
  });
  const cuerpo = await r.json().catch(() => null);
  if (!r.ok || !cuerpo) {
    if (r.status === 401 && !['login', 'yo'].includes(ruta)) mostrar('acceso');
    throw Object.assign(new Error(cuerpo?.error || 'No se pudo completar el pedido. Probá de nuevo.'), { estado: r.status, deApi: Boolean(cuerpo) });
  }
  return cuerpo;
}

const enlaceSeguro = (url) => (/^https?:\/\//i.test(url) ? url : '#');
const fechaCorta = new Intl.DateTimeFormat('es-AR', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const fechaHora = new Intl.DateTimeFormat('es-AR', { dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23' });
const dia = (iso) => fechaCorta.format(new Date(`${iso}T00:00:00Z`));
const momento = (iso) => fechaHora.format(new Date(iso));

function mostrar(vista) {
  for (const v of VISTAS) $(`vista-${v}`).hidden = v !== vista;
  $('menu').hidden = vista === 'acceso';
  for (const b of $('menu').querySelectorAll('[data-vista]')) {
    if (b.dataset.vista === vista) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
}

// --- Acceso ---------------------------------------------------------------------
function modoAcceso(registrando) {
  estado.registrando = registrando;
  $('titulo-acceso').textContent = registrando ? 'Crear una cuenta' : 'Ingresar';
  $('form-acceso').querySelector('[type=submit]').textContent = registrando ? 'Crear cuenta' : 'Ingresar';
  $('cambiar-modo').textContent = registrando ? 'Ya tengo cuenta' : 'Crear una cuenta';
  $('clave').autocomplete = registrando ? 'new-password' : 'current-password';
  $('nota-registro').hidden = !registrando;
  $('error-acceso').textContent = '';
}
$('cambiar-modo').addEventListener('click', () => modoAcceso(!estado.registrando));

$('form-acceso').addEventListener('submit', async (e) => {
  e.preventDefault();
  const boton = e.target.querySelector('[type=submit]');
  boton.disabled = true;
  $('error-acceso').textContent = '';
  try {
    await api(estado.registrando ? 'registro' : 'login', { metodo: 'POST', datos: { usuario: $('usuario').value, clave: $('clave').value } });
    e.target.reset();
    await entrar();
  } catch (error) {
    $('error-acceso').textContent = error.message;
  } finally {
    boton.disabled = false;
  }
});

$('salir').addEventListener('click', async () => {
  await api('logout', { metodo: 'POST' }).catch(() => {});
  location.reload();
});

// --- Novedades ---------------------------------------------------------------------
function dibujarTemas() {
  const alternar = (id) => {
    if (id === null) estado.elegidos.clear();
    else if (!estado.elegidos.delete(id)) estado.elegidos.add(id);
    dibujarTemas();
    buscar();
  };
  const boton = (id, nombre, cantidad) =>
    el('button', { type: 'button', 'aria-pressed': String(id === null ? !estado.elegidos.size : estado.elegidos.has(id)), onclick: () => alternar(id) }, nombre, cantidad === null ? null : el('span', {}, String(cantidad)));
  const foco = [...$('temas').querySelectorAll('button')].indexOf(document.activeElement);
  $('temas').replaceChildren(
    boton(null, 'Todos los temas', null),
    ...AREAS.flatMap(([area, titulo]) => [el('h2', { class: area }, titulo), ...estado.temas.filter((t) => t.area === area).map((t) => boton(t.id, t.nombre, t.cantidad))]),
  );
  if (foco >= 0) $('temas').querySelectorAll('button')[foco]?.focus();
  $('abrir-temas').textContent = estado.elegidos.size ? `Filtrar por tema (${estado.elegidos.size})` : 'Filtrar por tema';
}

$('abrir-temas').addEventListener('click', () => {
  const abierto = $('temas').classList.toggle('abierto');
  $('abrir-temas').setAttribute('aria-expanded', String(abierto));
});

function tarjeta(n) {
  const temas = n.temas.map((id) => estado.temas.find((t) => t.id === id)).filter(Boolean);
  return el('li', {},
    el('p', { class: 'origen' }, `${n.fuente_nombre}, ${n.fecha ? dia(n.fecha) : `sin fecha de publicación (detectada el ${momento(n.detectada_en)})`}`),
    el('h2', {}, el('a', { href: enlaceSeguro(n.url), target: '_blank', rel: 'noopener noreferrer' }, n.titulo)),
    n.resumen && el('p', { class: 'texto' }, n.resumen),
    temas.length ? el('p', { class: 'temas' }, ...temas.map((t) => el('span', { class: t.area }, t.nombre))) : null,
  );
}

async function buscar(agregar = false) {
  const pedido = ++estado.pedido;
  estado.pagina = agregar ? estado.pagina + 1 : 1;
  const filtros = { tema: [...estado.elegidos].join(','), q: $('q').value.trim(), fuente: $('fuente').value, desde: $('desde').value, hasta: $('hasta').value };
  const consulta = new URLSearchParams(Object.entries(filtros).filter(([, v]) => v));
  $('limpiar').hidden = !consulta.size;
  consulta.set('pagina', estado.pagina);
  consulta.set('limite', 30);
  try {
    const r = await api(`novedades?${consulta}`);
    if (pedido !== estado.pedido) return; // llegó tarde: ya hay otra búsqueda más nueva
    const items = r.novedades.map(tarjeta);
    if (agregar) $('lista').append(...items);
    else if (items.length) $('lista').replaceChildren(...items);
    else $('lista').replaceChildren(el('li', { class: 'vacio' }, $('limpiar').hidden ? 'Todavía no hay novedades guardadas. La primera lectura de las fuentes tarda unos minutos.' : 'No hay novedades con esos filtros.'));
    $('total').textContent = r.total === 1 ? '1 novedad' : `${r.total.toLocaleString('es-AR')} novedades`;
    $('mas').hidden = r.pagina * r.limite >= r.total;
  } catch (error) {
    if (pedido === estado.pedido) $('total').textContent = error.message;
  }
}

let espera;
$('filtros').addEventListener('input', () => {
  clearTimeout(espera);
  espera = setTimeout(buscar, 250);
});
$('filtros').addEventListener('submit', (e) => {
  e.preventDefault();
  buscar();
});
$('mas').addEventListener('click', () => buscar(true));
$('limpiar').addEventListener('click', () => {
  $('filtros').reset();
  estado.elegidos.clear();
  dibujarTemas();
  buscar();
});

// --- Fuentes -----------------------------------------------------------------------
const ESTADOS = { activa: 'Activa', parcial: 'Parcial', no_disponible: 'No disponible' };

async function cargarFuentes() {
  const { fuentes, leyendo } = await api('fuentes');
  const activas = fuentes.filter((f) => f.estado !== 'no_disponible').length;
  $('nota-fuentes').textContent = `${activas} de ${fuentes.length} portales se pueden leer.${leyendo ? ' Hay una lectura en curso: puede tardar varios minutos porque se respetan las pausas de cada sitio.' : ''}`;
  $('actualizar').disabled = leyendo;
  $('tabla-fuentes').replaceChildren(
    ...fuentes.map((f) => {
      const falla = f.estado !== 'no_disponible' && f.error;
      return el('div', { class: 'fila' },
        el('p', {}, el('a', { href: enlaceSeguro(f.portal), target: '_blank', rel: 'noopener noreferrer' }, f.nombre)),
        el('p', { class: `estado${falla || f.estado === 'no_disponible' ? ' no' : ''}` }, falla ? 'Con error' : ESTADOS[f.estado]),
        f.metodo && el('p', { class: 'chico' }, `${f.metodo}. ${f.cantidad} guardadas. ${f.ultima_lectura ? `Última lectura: ${momento(f.ultima_lectura)}.` : 'Todavía sin leer.'}`),
        f.detalle && el('p', { class: 'chico' }, f.detalle),
        falla ? el('p', { class: 'chico no' }, f.error) : null);
    }),
  );
  return fuentes;
}

$('actualizar').addEventListener('click', async () => {
  try {
    const r = await api('actualizar', { metodo: 'POST' });
    await cargarFuentes();
    if (!r.leyendo) $('nota-fuentes').textContent = 'Todas las fuentes se leyeron hace poco. Volvé a probar en media hora.';
  } catch (error) {
    $('nota-fuentes').textContent = error.message;
  }
});

// --- Tokens --------------------------------------------------------------------------
async function cargarTokens() {
  const { tokens } = await api('tokens');
  $('lista-tokens').replaceChildren(
    ...tokens.map((t) =>
      el('div', { class: 'fila' },
        el('p', {}, el('strong', {}, t.nombre), ' ', el('code', {}, `${t.prefijo}…`)),
        el('p', { class: 'chico' }, `${t.expira_en ? `Vence el ${momento(t.expira_en)}` : 'Sin vencimiento'}. ${t.ultimo_uso ? `Último uso: ${momento(t.ultimo_uso)}` : 'Sin uso todavía'}.`),
        el('button', {
          type: 'button', 'aria-label': `Revocar el token ${t.nombre}`,
          onclick: async () => {
            if (!confirm(`¿Revocar el token "${t.nombre}"? Las automatizaciones que lo usen van a dejar de funcionar.`)) return;
            await api(`tokens/${t.id}`, { metodo: 'DELETE' }).catch((error) => ($('error-token').textContent = error.message));
            await cargarTokens();
          },
        }, 'Revocar'))),
  );
}

$('form-token').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('error-token').textContent = '';
  try {
    const dias = $('dias-token').value;
    const r = await api('tokens', { metodo: 'POST', datos: { nombre: $('nombre-token').value, dias: dias ? Number(dias) : null } });
    $('valor-token').textContent = r.token;
    $('token-nuevo').hidden = false;
    $('nombre-token').value = '';
    await cargarTokens();
  } catch (error) {
    $('error-token').textContent = error.message;
  }
});

$('copiar').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('valor-token').textContent);
    $('copiar').textContent = 'Copiado';
  } catch {
    getSelection().selectAllChildren($('valor-token'));
    $('copiar').textContent = 'Seleccionado: usá Ctrl+C';
  }
  setTimeout(() => ($('copiar').textContent = 'Copiar'), 2500);
});
$('ejemplo').textContent = `${new URL('api/novedades', location.href)}?tema=ganancias,monotributo&despues_de=0`;

// --- Arranque ------------------------------------------------------------------------
$('menu').addEventListener('click', (e) => {
  const vista = e.target.dataset.vista;
  if (!vista) return;
  mostrar(vista);
  $('token-nuevo').hidden = true; // el token nuevo no queda a la vista al cambiar de sección
  $('valor-token').textContent = '';
  if (vista === 'fuentes') cargarFuentes().catch((error) => ($('nota-fuentes').textContent = error.message));
  if (vista === 'tokens') cargarTokens().catch((error) => ($('error-token').textContent = error.message));
});

async function entrar() {
  const [{ temas }, fuentes] = await Promise.all([api('temas'), cargarFuentes()]);
  estado.temas = temas;
  $('fuente').replaceChildren(el('option', { value: '' }, 'Todas'), ...fuentes.filter((f) => f.estado !== 'no_disponible').map((f) => el('option', { value: f.id }, f.nombre)));
  dibujarTemas();
  mostrar('novedades');
  await buscar();
}

try {
  const salud = await api('salud');
  $('cambiar-modo').hidden = !salud.registro_abierto;
  try {
    await api('yo');
    await entrar();
  } catch (error) {
    if (error.estado !== 401) throw error;
    mostrar('acceso');
  }
} catch (error) {
  if (error.deApi) $('sin-api').textContent = error.message;
  $('sin-api').hidden = false;
}
