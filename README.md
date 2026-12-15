# Novedades fiscales y laborales · Argentina

API que reúne novedades impositivas y laborales argentinas de organismos, tribunales y medios. Las clasifica por tema y las entrega por una web con usuario y contraseña, o por una API con token para automatizaciones como n8n.

- **26 portales** en el catálogo: 21 se leen y 5 no se pueden leer, con el motivo de cada uno [más abajo](#estado-de-las-fuentes).
- **Filtro por tema**: Ganancias, monotributo, IVA, Ingresos Brutos, convenio, paritarias, reforma laboral, SRT y más.
- **API tokens** de solo lectura, con vencimiento y revocables.
- **Dos dependencias** (Express y cheerio). La base es SQLite, incluida en Node: no hay que instalar un motor aparte.

## Instalación

Necesitás [Node.js](https://nodejs.org) 22.13 o superior.

```
git clone https://github.com/arrateruben-del/novedades-fiscales-ar.git
cd novedades-fiscales-ar
npm install
npm run usuario
npm start
```

`npm run usuario` crea tu cuenta: pide usuario y contraseña (mínimo 10 caracteres). Después abrí <http://127.0.0.1:3000>.

La primera lectura arranca sola a los pocos segundos y tarda varios minutos, porque entre pedidos a un mismo sitio se esperan al menos 10 segundos. Las novedades van apareciendo a medida que se leen.

### Comandos

| Comando | Qué hace |
|---|---|
| `npm start` | Inicia la API y la web, y lee las fuentes en forma periódica |
| `npm run usuario` | Crea un usuario o le cambia la contraseña |
| `npm run usuario -- --borrar` | Borra una cuenta, sus sesiones y sus tokens |
| `npm run leer` | Lee las fuentes una vez y termina. Acepta ids: `npm run leer -- arca srt` |
| `npm test` | Corre las pruebas automáticas, sin salir a internet |

## Variables de entorno

Todas son opcionales. Para cambiarlas, copiá `.env.example` como `.env`. Ese archivo no se sube al repositorio.

| Variable | Por defecto | Para qué sirve |
|---|---|---|
| `PUERTO` | `3000` | Puerto de la API. También se acepta `PORT` |
| `HOST` | `127.0.0.1` | Dirección donde escucha. `0.0.0.0` la hace accesible desde afuera |
| `BASE_DATOS` | `./datos/novedades.db` | Archivo de la base SQLite |
| `REGISTRO_ABIERTO` | `false` | Con `true`, cualquiera puede crear una cuenta desde la web |
| `COOKIE_SEGURA` | `false` | Poné `true` cuando la sirvas por HTTPS |
| `PROXIES_DE_CONFIANZA` | `0` | Cantidad de proxies delante de la API, para limitar intentos por IP real |
| `LECTURA_AUTOMATICA` | `true` | Con `false`, las fuentes se leen solo cuando lo pedís |
| `USER_AGENT` | `NovedadesFiscalesBot/1.0` | Cómo se identifica ante los portales. Conviene sumarle una URL de contacto |

## Usarla desde n8n

1. En la web, entrá a **API token**, generá uno y copialo. Se muestra una sola vez.
2. En n8n, agregá un nodo **HTTP Request**:
   - **Method**: `GET`
   - **URL**: `https://TU-SERVIDOR/api/novedades`
   - **Authentication**: Generic Credential Type → **Bearer Auth**, con el token
   - **Query Parameters**: por ejemplo `tema` = `ganancias,monotributo` y `limite` = `100`
3. Agregá un nodo **Split Out** sobre el campo `novedades` para tener un ítem por novedad.
4. Para procesar solo lo nuevo, agregá **Remove Duplicates** con la opción de comparar contra ejecuciones anteriores, usando el campo `id`.

Si preferís llevar la cuenta vos, empezá con `despues_de=0`, guardá el `ultimo_id` de cada respuesta y mandalo como `despues_de` en la siguiente: la API devuelve solo lo posterior, en orden.

> **n8n tiene que poder llegar a la API.** Si usás n8n en la nube, `127.0.0.1` no le sirve: hay que alojar la API en un servidor con HTTPS. Si n8n corre en Docker en tu PC, usá `http://host.docker.internal:3000` y `HOST=0.0.0.0`.

## Endpoints

El token va en el encabezado `Authorization: Bearer nov_...` o en `X-API-Key: nov_...`. Las respuestas son JSON. Los errores llegan como `{ "error": "..." }`.

| Método y ruta | Acceso | Qué hace |
|---|---|---|
| `GET /api/novedades` | Token o sesión | Lista novedades con filtros |
| `GET /api/novedades/:id` | Token o sesión | Una novedad |
| `GET /api/temas` | Token o sesión | Temas disponibles y cantidad de novedades |
| `GET /api/fuentes` | Token o sesión | Los 26 portales, su estado y última lectura |
| `GET /api/salud` | Público | Indica si la API responde |
| `POST /api/login` | Público | Inicia sesión: `{ "usuario", "clave" }` |
| `POST /api/registro` | Público, si está habilitado | Crea una cuenta |
| `POST /api/logout` | Sesión | Cierra la sesión |
| `GET /api/yo` | Sesión | Usuario actual |
| `GET /api/tokens` | Sesión | Lista tus tokens, sin mostrar su valor |
| `POST /api/tokens` | Sesión | Crea uno: `{ "nombre", "dias" }`. `dias` es opcional |
| `DELETE /api/tokens/:id` | Sesión | Revoca un token |
| `POST /api/actualizar` | Sesión | Lee ahora las fuentes que no se leyeron en los últimos 30 minutos |

### Filtros de `/api/novedades`

| Parámetro | Ejemplo | Detalle |
|---|---|---|
| `tema` | `ganancias,srt` | Uno o varios. Trae las que tengan alguno |
| `area` | `laboral` | `impositivo` o `laboral` |
| `fuente` | `arca,arba` | Una o varias |
| `q` | `retenciones` | Busca todas las palabras en título y resumen, sin importar tildes |
| `desde`, `hasta` | `2026-12-01` | Fecha de publicación o, si el portal no la informa, de detección. Lo que ya estaba publicado sin fecha cuando se leyó la fuente por primera vez no entra en este filtro |
| `despues_de` | `1500` | Solo las de `id` mayor, de la más vieja a la más nueva |
| `limite`, `pagina` | `50`, `1` | Hasta 200 por página |

```
curl -H "Authorization: Bearer nov_TU_TOKEN" "http://127.0.0.1:3000/api/novedades?tema=ganancias&limite=1"
```

```json
{
  "total": 23,
  "pagina": 1,
  "limite": 1,
  "ultimo_id": 67,
  "novedades": [
    {
      "id": 67,
      "titulo": "Ganancias: contadores plantan bandera ante ARCA y piden actualizar las tablas de retenciones",
      "resumen": null,
      "url": "https://eleconomista.com.ar/economia/ganancias-contadores-plantan-bandera-arca-piden-actualizar-tablas-retenciones-n100457",
      "fecha": "2026-12-14",
      "detectada_en": "2026-12-15T05:22:24.056Z",
      "fuente": "el-economista",
      "fuente_nombre": "El Economista",
      "temas": [
        "arca",
        "ganancias"
      ]
    }
  ]
}
```

`fecha` es `null` cuando el portal no informa la fecha de publicación. En ese caso usá `detectada_en`, que es cuándo la encontró la API.

### Temas

- **Impositivo**: `ganancias`, `monotributo`, `iva`, `ingresos-brutos`, `bienes-personales`, `facturacion`, `resolucion-general`, `vencimientos`, `planes-de-pago`, `arca`, `provinciales`, `convenio-multilateral`, `penal-tributario`, `impuestos`
- **Laboral**: `convenio`, `paritaria`, `reforma-laboral`, `srt`, `empleo`, `casas-particulares`, `jubilaciones`
- **General**: `jurisprudencia`, `boletin-oficial`

Para sumar un tema, agregá una línea en [`src/temas.js`](src/temas.js). Se aplica a lo que se lea desde ese momento.

## Estado de las fuentes

Verificado el 15/12/2026 contra los sitios reales. El estado en vivo está en la sección **Fuentes** de la web y en `/api/fuentes`.

**Se leen (21)**

| Fuente | Cómo se lee | Aclaración |
|---|---|---|
| [Ámbito · Novedades fiscales](https://www.ambito.com/novedades-fiscales) `ambito-novedades-fiscales` | Listado HTML de la sección |  |
| [Ámbito · Impuesto](https://www.ambito.com/impuesto-a5128744) `ambito-impuestos` | Sitemap de noticias y listado HTML | Suma lo que aparezca en el sitemap general de Ámbito y coincida con algún tema. |
| [El Economista](https://eleconomista.com.ar/tags/impuestos-t853) `el-economista` | Sitemap de noticias y listado HTML | Las notas tomadas del listado no informan fecha de publicación. |
| [iProfesional · Impuestos](https://www.iprofesional.com/impuestos) `iprofesional` | Sitemap de noticias de la sección |  |
| [El Cronista](https://www.cronista.com/fiscal/) `cronista` | Feed RSS de noticias | La sección /fiscal/ solo muestra notas viejas; se lee el feed general y se filtra por tema. |
| [BAE Negocios](https://www.baenegocios.com/) `bae-negocios` | Listado HTML de Economía | No tiene sitemap ni RSS. |
| [Tributum](https://tributum.news/) `tributum` | Feed RSS | Se lee solo en la ventana horaria que pide su robots.txt (0 a 9 h de Argentina), con 60 segundos entre pedidos. |
| [Boletín Oficial de la Provincia de Buenos Aires](https://boletinoficial.gba.gob.ar/) `boletin-pba` | HTML de la última edición | El contenido se publica solo en PDF: se avisa cada edición con el enlace a sus secciones, sin detalle por norma. |
| [Boletín Oficial de la República Argentina](https://www.boletinoficial.gob.ar/) `boletin-nacional` | HTML de la primera sección | Solo normas de organismos con competencia impositiva o laboral. La segunda sección no se lee. |
| [Infoleg](https://www.infoleg.gob.ar/) `infoleg` | Dataset abierto de datos.jus.gob.ar | El dataset se actualiza cada varias semanas, no a diario. Se guardan los últimos 120 días. |
| [ARCA (ex AFIP) · Novedades](https://www.afip.gob.ar/genericos/micrositios/) `arca` | XML público de novedades | El enlace original es un índice fijo de micrositios. Se lee el XML de novedades destacadas que usa la portada de ARCA. |
| [Comisión Arbitral (COMARB)](https://www.ca.gob.ar/) `comarb` | HTML de resoluciones del año | El listado no informa la fecha de cada resolución. |
| [ARBA](https://web.arba.gov.ar/biblioteca-legal) `arba` | Listado HTML de noticias | La Biblioteca Legal es un índice fijo; las novedades salen de la sección Noticias del mismo sitio. |
| [Secretaría de Trabajo](https://www.argentina.gob.ar/capital-humano/trabajo) `trabajo` | HTML de noticias del área |  |
| [Gobierno de la Provincia de Buenos Aires](https://www.gba.gob.ar/historialdenoticias2021?type_1=All&combine=) `gba` | Listado HTML de noticias |  |
| [Superintendencia de Riesgos del Trabajo](https://www.argentina.gob.ar/srt) `srt` | HTML de noticias del área |  |
| [Corte Suprema de Justicia de la Nación](https://www.csjn.gov.ar/) `csjn` | HTML de novedades de la portada | Solo los avisos en HTML. Los fallos en PDF no se abren. |
| [Suprema Corte de Buenos Aires](https://www.scba.gov.ar/) `scba` | HTML de Actualidad | El sitio no informa la fecha de las notas. |
| [Tribunal Fiscal de la Nación](https://www.argentina.gob.ar/tribunalfiscal) `tfn` | HTML de noticias y planilla pública de sentencias | Las sentencias salen de la planilla abierta que el Tribunal muestra en su página, con la demora que tenga su carga. |
| [Consejo de la Magistratura CABA](https://consejo.jusbaires.gob.ar/institucional/jurisdiccion/fuero-contencioso-administrativo-y-tributario/) `jusbaires` | HTML de novedades | La página del fuero es institucional y fija; se leen las novedades del mismo sitio. |
| [SAIJ · Normas y novedades de ARCA](https://www.saij.gob.ar/) `saij` | JSON público del buscador |  |

**No se pueden leer (5)**

| Fuente | Motivo |
|---|---|
| [Fiscal.com.ar](https://www.fiscal.com.ar/) `fiscal-com-ar` | Sus términos de uso prohíben el scraping automatizado, aunque robots.txt lo permita. Hace falta la autorización del sitio. |
| [Biblioteca Electrónica de ARCA](https://biblioteca.afip.gob.ar/search/query/index.aspx) `biblioteca-arca` | Es un buscador por formulario, sin listado de novedades ni feed, y su robots.txt redirige a una página de error. Las Resoluciones Generales se cubren con el Boletín Oficial, SAIJ e Infoleg. |
| [ANSES · Actos administrativos](https://www.anses.gob.ar/transparencia/toda-la-informacion-sobre-transparencia/actos-administrativos) `anses` | El sitio bloquea los lectores automáticos con un sistema anti-bots (respuesta 403) y eso no se evade. Las normas de ANSES que salen en el Boletín Oficial llegan por esa fuente y por Infoleg. |
| [Poder Judicial de la Nación](https://www.pjn.gov.ar/) `pjn` | La página es una aplicación sin contenido en el HTML, sin feed ni API documentada; sus novedades salen de un servicio interno que no está ofrecido para terceros. |
| [Checkpoint · La Ley](https://www.checkpoint.laleyonline.com.ar/maf/api/widgetshomepage?area-of-interest=laleyfiscal) `checkpoint` | Es un servicio por suscripción: el enlace redirige al inicio de sesión. No se lee contenido pago. |

### Cómo se leen

Se sigue este orden: API o dataset, después RSS o sitemap, y el HTML solo cuando no queda otra opción. El lector:

- si un sitio pide bajar el ritmo (429 o 503), lo deja en pausa el tiempo que indique, o una hora;
- consulta el `robots.txt` de cada sitio una vez por día y no pide lo que prohíbe, tampoco al seguir una redirección;
- hace un pedido por vez a cada sitio y espera 10 segundos, o más si el sitio lo pide (60 en Tributum, dentro de su ventana horaria);
- se identifica con un User-Agent propio y no simula ser un navegador ni evade bloqueos;
- pregunta si el contenido cambió antes de bajarlo, cuando el sitio lo permite, y no vuelve a abrir una norma ya leída;
- no abre la segunda sección del Boletín Oficial ni archivos PDF.

Se guardan título, resumen breve, fecha y enlace. Nunca la nota completa.

> **Antes de difundir el contenido, revisá los términos de cada medio.** `robots.txt` no es un permiso legal. Los de El Economista y BAE Negocios, por ejemplo, prohíben reproducir su contenido sin autorización, y los del primero lo limitan al uso personal. Esta API está pensada para consulta propia.

### Limitaciones

- Una misma norma puede aparecer desde varias fuentes, por ejemplo Boletín Oficial, SAIJ e Infoleg. Si dos fuentes comparten el enlace, queda la primera que lo leyó.
- Los temas se asignan por palabras clave: puede haber omisiones o etiquetas de más.
- Se abren hasta 25 notas por lectura para completar la fecha; el resto queda sin fecha.

### Si una fuente deja de funcionar

Cuando un portal cambia su diseño, la fuente aparece **Con error** y el resto sigue andando. Cada una se define en [`src/fuentes.js`](src/fuentes.js): alcanza con corregir su selector.

## Ponerla en un servidor

GitHub Pages no alcanza: sirve archivos fijos y esta API necesita un proceso encendido. Usá un servidor con Node y **disco persistente**, porque en SQLite están las cuentas, los tokens y las novedades. Configurá:

- `HOST=0.0.0.0` y `COOKIE_SEGURA=true`, siempre detrás de HTTPS;
- `PROXIES_DE_CONFIANZA=1` si hay un proxy delante;
- una copia de seguridad periódica de la carpeta `datos/`.

## Seguridad

- Las contraseñas se guardan con scrypt y sal propia; sesiones y tokens, solo como hash SHA-256.
- La cookie de sesión es `HttpOnly` y `SameSite=Strict`.
- Hay límite de intentos de ingreso por IP y por usuario.
- Un token solo puede leer: no crea otros tokens ni cambia la cuenta.

## Legal

[Política de Privacidad](privacy/index.html) · [Términos y Condiciones](terms/index.html) · Código con [licencia MIT](LICENSE), que no alcanza al contenido de las fuentes.
