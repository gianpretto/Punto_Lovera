# Punto Lovera

Plataforma de subastas online de fondos de comercio / locales comerciales en
el conurbano bonaerense (GBA), con puja en vivo (video + chat) al estilo
remate. Proyecto de Gian para un amigo/colega — desarrollo part-time,
delegado en gran parte a Claude, con revisión conjunta periódica.

## Cómo trabajamos

- Gian tiene poco tiempo: la idea es que Claude avance de forma autónoma en
  tareas concretas (backend primero, después frontend) mientras Gian sigue
  con su trabajo principal, y se revisa junto de tanto en tanto.
- Sin gateway de pago dentro de la app — pedido explícito del colega de Gian.
  La app solo debe *mostrar* datos de transferencia/alias/QR; el pago se
  hace fuera de la plataforma. Si esto cambia, avisar antes de tocarlo.
- Puja en vivo requiere WebSockets (ya implementado con Socket.io).
- Hay un repo separado de un colega (Francis, `rtsp-manager`) para
  video/webcam en vivo, que se integra vía proxy autenticado en vez de
  reescribirlo.

## Cómo pushear a GitHub (importante, leer antes de reintentar nada)

**Actualización (oct 2026):** si la sesión corre en la app de escritorio
de Claude directamente sobre la compu de Gian (Windows, carpeta
`Punto_Lovera_Front`), `git push origin main` funciona: usa el Git
Credential Manager de Windows. Lo de abajo aplica solo a sesiones en el
sandbox de la nube.

Esta sesión corre en un sandbox de la nube de Anthropic. **Ese sandbox NO
tiene, y nunca va a tener, credenciales de GitHub de Gian** — es una
limitación conocida y actual de la plataforma (proxy de git bloquea
repos no autorizados explícitamente para la sesión). No tiene sentido
que una futura sesión reintente `git push` desde ahí una y otra vez.

El flujo que sí funciona, y que hay que seguir usando:

1. Gian conecta la carpeta de su compu (`Punto_Lovera_Front`, en
   `C:\Users\Gian\Desktop\puntoLovera-front\Punto_Lovera_Front`) a la sesión
   de Claude, vía el bridge de dispositivo ("Link to this computer" en la
   app de escritorio).
2. Claude escribe los archivos y hace `git commit` directamente en esa
   carpeta conectada (que es la carpeta real de la compu de Gian, no una
   copia) usando las herramientas `device_bash` / `device_commit_files`.
   Ojo: ese `device_bash` corre en una VM Linux aislada, separada de su
   Windows real — tampoco tiene sus credenciales, así que **tampoco se
   puede pushear desde ahí**. Solo sirve para escribir archivos y commitear
   localmente.
3. Gian pushea él mismo desde su Git Bash real en Windows (ahí sí están sus
   credenciales guardadas), con `git push origin main`, cuando le queden
   commits pendientes.

Si en algún momento Anthropic arregla el acceso de git desde el sandbox en
la nube, este proceso se puede simplificar. Hasta entonces, este es el
camino.

## Flujo de navegación (referencia de producto)

`docs/flujo-navegacion.md` (+ la imagen `docs/flujo-navegacion.webp`):
diagrama de qué secciones existen y cómo se conectan — menú principal,
panel de usuario (Perfil / Crédito disponible / Mis compras y ofertas /
Log Out), Sign Up, y la regla de **Ingresar al remate**: si no está
registrado → Sign Up; si no cargó sus datos → Perfil; si no tiene crédito
→ Cargar crédito. Al final del doc está la lista de diferencias con lo
implementado; usarla como backlog de producto.

## Deploy

- **Backend → Railway** (Root Directory `backend`, config en
  `backend/railway.json`): build `npm run build`, start `npm run
  start:prod` (aplica migraciones con `dist/db/migrate.js` y levanta el
  server), healthcheck `/api/health`. Variables: `DATABASE_URL` (Neon
  pooler), `MIGRATIONS_DATABASE_URL` (Neon directa, opcional),
  `JWT_SECRET`, `FRONTEND_URL` (lista separada por comas; la primera se usa
  en los links de los mails), `UPLOAD_DIR` (mount path de un **Volume**, si
  no los archivos se borran en cada deploy), `TRANSFER_*`, `SMTP_*`
  (sin SMTP los mails solo se loguean), `RTSP_*`.
- **Primer admin en producción** (no correr el seed ahí):
  `ADMIN_EMAIL=... ADMIN_PASSWORD=... npm run create-admin` apuntando a la
  base de producción (también sirve con `ADMIN_ROLE=MARTILLERO`).
- **Front React → Vercel**: proyecto con Root Directory `frontend-react`
  (`frontend-react/vercel.json`, SPA rewrites) y `VITE_API_URL` = URL de
  Railway. El proyecto Vercel actual publica el Angular (`frontend/`).
- **Base**: Neon. Rama `dev` para desarrollo/pruebas (es la de
  `backend/.env`), `production` para datos reales (vaciada, sin seed).
- Comprobantes de transferencia: privados, se sirven solo por
  `GET /api/creditos/:id/archivo` (dueño o admin). `/uploads/lots` sí es
  público.

## Video en vivo con OBS (decisión oct 2026, implementado)

El martillero transmite desde **una PC con OBS** al servicio `media-server/`
(nginx-rtmp en Alpine, basado en el del repo de Francis; segundo servicio
en Railway). Flujo:

1. Panel del martillero → "Generar clave de transmisión": guarda un token
   al azar en `auctions.camera_id`; OBS usa Servidor = `RTMP_PUBLIC_URL`
   (TCP Proxy de Railway al 1935) y Clave = `camera_<camera_id>`.
2. Al publicar, nginx llama `on_publish` → `POST /api/live/rtmp/publish?secret=RTMP_AUTH_SECRET`
   (form, `name=<clave>`); el backend acepta solo claves vigentes de
   subastas PROXIMA/ACTIVA. `deny play all`: nadie mira por RTMP.
3. nginx genera HLS en `/hls/camera_<id>/index.m3u8` (puerto 8080, red
   privada); el backend lo sirve por `GET /api/subastas/:id/vivo/hls/...`
   con JWT o pase de invitado. `LivePlayer` (hls.js) lo reproduce.
4. "Detener y anular clave" borra `camera_id` y corta OBS vía
   `/control/drop/publisher`.

Variables: backend `VIDEO_MODE=obs`, `MEDIA_SERVER_URL` (privada del
media-server, :8080), `RTMP_PUBLIC_URL`, `RTMP_AUTH_SECRET`; media-server
`BACKEND_INTERNAL_URL` (privada del backend, **http**, nginx-rtmp no habla
https), `RTMP_AUTH_SECRET` (el mismo), `PORT=8080`. `VIDEO_MODE=rtsp`
mantiene el modo anterior con rtsp-manager. Ojo: nginx-rtmp resuelve el DNS de `on_publish` una sola vez; por eso
valida vía `http://127.0.0.1:8080/auth/publish` (proxy_pass por variable +
`resolver` del contenedor), si no cada deploy del backend (IP interna
nueva) rompía las transmisiones. Último recurso si OBS falla:
vivo de YouTube embebido (lo ve cualquiera con el link).

## Cámara del martillero por WebRTC (nov 2026, implementado, modo por defecto)

El cliente dejó OBS/stream (5-15 s de demora por HLS) y pidió algo simple
y casi sin demora: la cámara del martillero en un recuadro y en el centro
las fotos del lote en remate. `VIDEO_MODE=webrtc` (default): el martillero
toca "Prender cámara" en su panel (`useCamaraEmisor`, `services/camara.ts`)
y su navegador manda video+audio **directo a cada espectador** (P2P,
640x360, 600 kbps; pensado para menos de ~30 espectadores, el cliente
estimó menos de 30). El backend solo hace la señalización
(`sockets/camara.socket.ts`: `cam:start/stop/watch/signal`, `cam:on/off/viewer`;
solo reenvía entre el emisor y sockets de esa sala; emisor en memoria, una
réplica) y abre la subasta al prender la cámara como hacía OBS. La pestaña
del panel tiene que quedar abierta. STUN de Google por defecto; si hay
celulares que no conectan, cargar un TURN en `WEBRTC_ICE_SERVERS`. Para
más espectadores: SFU (LiveKit Cloud). `VIDEO_MODE=obs` sigue funcionando
igual que antes (la sala usa `LivePlayer` en el recuadro de la cámara).
`vercel.json` permite `camera=(self), microphone=(self)`.

Sala (`SubastaActiva`): grilla descripción | fotos del lote
(`components/lotes/CarruselFotos`, tocar abre `VisorLote` en esa foto) |
cámara + chat, barra de oferta abajo; pantalla completa = toda la sala.
Celular: cámara → fotos → ofertar → chat → descripción.

## Postores de sala (pedido del cliente, dic 2026)

En el panel del martillero ("Postores de sala"): nombres editables (arranca
con 4, "+ Agregar postor") y un botón "Ofertar" por cada uno que hace la
oferta mínima del momento a su nombre. Para mantener viva la puja. En el
chat salen **siempre marcados** como "Pedro (sala)" (acordado con Gian:
sin la marca serían postores falsos que se hacen pasar por compradores; no
sacarla). Tabla `floor_bidders` (migración 0014), `bids.floor_bidder_id`
(user_id = el martillero que la cargó), `lots.leader_floor_bidder_id`
(excluye a `leader_id`), `chat_messages.floor_bidder_name`. Si gana un
postor de sala, el lote queda vendido sin compra (`closeLotAndCreatePurchase`
devuelve null; `lot:sold` con "Pedro (sala)"). Anular su oferta recalcula
igual que una puja normal. Endpoints: `GET/POST /subastas/:id/postores-sala`,
`PATCH .../:postorId`, `POST .../:postorId/ofertar`.

## Pedidos de Gian (dic 2026, implementados)

- **Panel del martillero = lo mismo que la sala**: el chat sale a
  `pages/SubastaActiva/ChatSala.tsx` (público, privados, responder en
  privado, silenciar/expulsar; usa los estilos de `SubastaActiva.module.scss`)
  y lo usan la sala y el panel (columna derecha, debajo de Subasta/Cámara).
  "Mensajes privados" y "Sancionados" del panel siguen igual. Cámara: si
  transmite este dispositivo se ve su cámara; si transmite otro martillero
  (u otra pestaña), el panel lo mira como espectador (`useCamaraEspectador`
  con el socket de la sala, sin sonido; no se mira a sí mismo para no
  subir una copia más). "Lote en remate": "LOTE 2" (bis), título y
  `CarruselFotos` (abre `VisorLote`). Precios, montos y "Ofertar $X" con
  `$font-destacada` 800 (como `.precioActual` de la sala).
- **Chat**: las ofertas dicen "Ofertó $X" (`realtime.service.ts`); los
  mensajes viejos quedan con "ofreció".
- **Últimos adjudicados** (sala, en lugar de "Últimas ofertas"): los últimos
  5 lotes vendidos del remate (lote, ganador como en el chat o "Pedro (sala)",
  monto, hora). `getAdjudicados` en `realtime.service.ts`; van en
  `auction:state` y en cada `lot:change` (que sale justo después de
  `lot:sold`). `lots.sold_at` (migración 0015, completa los ya vendidos).
- **Descripción del lote con negrita/cursiva**: botones B / I en
  Nuevo/Editar lote (envuelven la selección con `**...**` / `*...*`);
  `components/ui/TextoFormato` arma `<strong>`/`<em>` con React (nunca HTML
  del usuario) en la sala, `TarjetaLote` y `VisorLote`. Las marcas cuentan
  para el largo máximo (5000, igual en back y front).
- **Fotos al crear un lote**: botón "Elegir fotos" con el input escondido
  adentro (como "Subir fotos") y lista de archivos elegidos. Los otros
  `type="file"` ya estaban bien (portada y fotos de lote: el botón es el
  label; comprobante: la zona entera es el botón a propósito; avatar: botón
  que abre un input oculto).

## Requerimientos de Gian (17 y 21 dic 2026, implementados)

- **Roles** (`frontend-react/src/services/roles.ts`, `conduceRemate` en
  `backend/src/services/visibilidad.ts`): en la base no cambiaron los
  valores, cambia cómo se muestran. `ADMIN` = **"Martillero"** (todo) y
  `MARTILLERO` = **"Moderador"**: administra subastas, lotes y personas,
  modera el chat y contesta privados, pero no prende la cámara, no
  adjudica, no cambia el lote en remate, no corrige en vivo, no anula
  ofertas, no usa los postores de sala ni abre/finaliza (403). Comprobantes,
  reintegros, consultas y configuración siguen siendo solo de `ADMIN`.
- **Lote**: descripción, precio base e incremento opcionales. Sin base
  (`starting_price` 0) la primera oferta mínima es el incremento; sin
  incremento, $1.000.
- **Las ofertas arrancan en cero** (22 dic): `current_price` empieza en 0 y la
  primera oferta mínima es el incremento, que el martillero va cambiando en
  vivo. El precio base es solo un dato interno para ellos: no afecta las
  ofertas (reemplaza a "la primera oferta mínima es la base"; migración 0017).
- **Bajar el martillo** (22 dic): botón del panel que avanza 3 → 2 → 1 →
  "¡Vendido!" (adjudica), todo a mano, sin tiempos. `POST /subastas/:id/conteo
  { valor }`, evento `lot:count` y `conteo` en el estado de la sala; en
  memoria. Una oferta nueva, anular o cambiar de lote lo corta. Al adjudicar
  el panel manda `monto`: si entró otra oferta justo antes, no se adjudica.
- **Apagar solo la imagen** (cámara WebRTC): botón instantáneo del panel; el
  sonido y las conexiones siguen (`cam:image`, `sinImagen`). "Cortar
  transmisión" es el que apaga todo.
- **Listas en la descripción del lote**: botón de lista junto a B / I; cada
  renglón que empieza con `- ` es un ítem (`TextoFormato`); Enter sigue la lista.
- **Zoom de fotos** (`components/lotes/FotoZoom`, en la foto sola de
  `VisorLote`): rueda, pellizco, doble toque, − / + y arrastrar, hasta 6x.
- **Panel**: descripción del lote debajo del título; se sacó la sección
  "Mensajes privados" (están en el chat).
- **Archivar subasta** (`auctions.archived_at`, migración 0016): `PATCH
  /subastas/:id { archived }`. Sale de todas las listas y queda oculta; el
  staff las ve con `?archivadas=1` ("Ver archivadas"). No se puede en vivo.
  Al desarchivar sigue oculta hasta publicarla.
- **Lotes en el celular**: "Agregar lote" también debajo de la lista; el
  editor se abre y la pantalla va hasta él; orden: datos → fotos → Guardar/Cerrar.
- Perfil: iniciales si no hay foto (la foto sigue siendo opcional y local
  al navegador). Ojo en las contraseñas (`Campo`). Aviso "Martillero
  silenciado" en la sala (`cam:mute`). Fotos verticales enteras en `VisorLote`.

## Administración, reintegros y seguridad (oct 2026)

- **Admin de subastas** (MARTILLERO/ADMIN): `/admin/subastas` (lista),
  `/admin/subastas/nueva` y `/admin/subastas/:id` (datos, portada con
  `POST /api/subastas/:id/portada`, lotes y fotos; borrar foto
  `DELETE /api/subastas/:auctionId/lotes/:lotId/imagenes/:imageId`).
  Reglas: no se cambia el precio base ni se borra un lote con pujas o
  vendido; no se borra una subasta con pujas/ventas (usar CANCELADA).
- **Reintegros** (devolver crédito no usado): `credit_withdrawals`
  (migración 0006). El pedido PENDIENTE reserva su monto (suma en
  `getHeldCredit`); el admin lo aprueba en `/admin/reintegros` después de
  transferir (descuenta del saldo) o lo rechaza (libera). Mails en ambos casos.
- **Seguridad**:
  - Rate limits (`middleware/rateLimit.middleware.ts`): login 10 fallidos
    / 15 min por IP+email (y 50 por IP), registro/forgot/resend 5 por hora,
    general 600/min (excluye el proxy HLS y el callback RTMP). Contadores en
    memoria: con varias réplicas hay que pasar a Redis.
  - `TRUST_PROXY` (default 1, el edge de Railway) para la IP real.
  - Pujar exige mail verificado (el login no). Link de verificación vence
    a las 48 h. Tokens de verificación/reset guardados como SHA-256.
  - Sala: pujar/chatear exige `auction:join` de esa subasta; chat solo con
    la subasta ACTIVA; límites por usuario (5 msjs y 10 pujas / 10 s);
    `maxHttpBufferSize` 16 KB.
  - Uploads: extensión según el mimetype (no el nombre del cliente);
    errores de multer → 400/413.
  - Sesiones revocables (nov 2026, `session.service.ts`): el JWT lleva
    `sv` = `users.session_version`; cambiar (`POST /auth/me/password`) o
    recuperar la contraseña y dar de baja la cuenta la suben y cierran
    todas las sesiones. El rol sale de la base (caché en memoria de 30 s).
  - Proxy de video: solo acepta nombres de archivo de stream (antes
    `..%2F`/`%3F` llegaban al media-server: `/stat`, `/control/drop`).
  - `?volver=` validado con `destinoSeguro` (rechaza `/\evil.com`).
  - `test/exposicion-datos.test.ts` recorre endpoints y eventos de la sala
    buscando datos personales de otros usuarios o internos: sumar ahí los
    endpoints nuevos.
  - Pendiente: el registro revela si un mail existe (decisión de producto), y las
    fechas `defaultNow()` dependen de la zona horaria de la conexión (Neon
    usa UTC: no cambiarla).
- **Tests**: `cd backend && npm test` (vitest + PGlite en memoria, no
  necesita base ni servicios externos; ver `backend/test/`). CI en
  `.github/workflows/backend-tests.yml` en cada push a `main`.

## Decisiones del cliente (oct 2026)

- **Textos e imágenes de toda la web**: los está haciendo la diseñadora.
  No reescribir textos ni cambiar imágenes por iniciativa propia (los de
  FAQ / Cómo participar / garantías son borradores hasta que lleguen).
- **Datos de facturación**: todavía no definidos por el cliente.
- **Apertura de la subasta**: el remate empieza cuando empieza la
  transmisión. Al aceptar el `on_publish` de OBS, una subasta PROXIMA pasa
  sola a ACTIVA si faltan como mucho `AUTO_OPEN_WINDOW_HOURS` (default 2)
  para el horario; si no, solo se acepta el video (prueba de OBS). El
  martillero también puede abrirla a mano.
- **Mails únicos**: no puede haber dos cuentas con el mismo mail; se
  avisa en el registro ("Ya existe una cuenta con ese email"). Los mails
  se normalizan a minúsculas sin espacios (migración 0007).

## Listado paginado y entorno de prueba sin mail (nov 2026)

- `GET /api/subastas?status=ACTIVA,PROXIMA&page=1&pageSize=6` (máx. 24):
  paginado en la base, en el orden de la web (en vivo → próximas por fecha
  → terminadas, la más reciente primero); responde `{ auctions, total,
  page, pageSize, pages }`. Sin `page` devuelve la lista completa (admin).
  Front: `useAuctionsPage` (Todas las subastas, 6 por página en 3 x 2) y
  `useAuctions(estados, cantidad)` (Home 4, Quiénes somos 4).
- Catálogo de bienes (DetalleSubasta) paginado igual: la ficha se pide sin
  lotes (`GET /api/subastas/:id?lots=false`, trae `lotCount`) y los lotes
  por página con fotos (`GET /api/subastas/:id/lotes?page=1&pageSize=6`,
  máx. 30, por número). Sin `lots=false` la subasta viene completa (sala,
  martillero, admin). Paginador compartido: `components/ui/Paginacion`.
- `SKIP_EMAIL_VERIFICATION=true` (solo pruebas sin SMTP): el registro deja
  la cuenta validada, se puede ofertar sin validar y el front entra directo
  a `/datos`. Avisa en los logs al arrancar. Sacarlo antes de producción.

## Ingreso con Google (nov 2026)

"Continuar con Google" en Login y Registro (`components/auth/BotonGoogle`,
botón oficial de Google Identity Services, modo popup). El front pide el
Client ID a `GET /api/auth/google/config` (si `GOOGLE_CLIENT_ID` está
vacío en Railway, el botón no aparece) y manda el ID token a
`POST /api/auth/google`, que lo verifica con `google-auth-library`
(firma, audiencia y `email_verified`). Cuenta vinculada por `users.google_id`
(migración 0009); si ya existía una cuenta con ese mail, se vincula y queda
con el mail verificado; si no, se crea sin contraseña (`password_hash`
null; puede ponerse una con "Olvidé mi contraseña") y se manda a `/datos`.
Las cuentas de Google no necesitan el mail de validación (sirve aunque no
haya SMTP). CSP de Vercel permite `accounts.google.com/gsi`. Para
configurarlo: Google Cloud Console → ID de cliente de OAuth tipo
"Aplicación web" con orígenes autorizados `https://punto-lovera.vercel.app`
y `http://localhost:5173`.

## Pedidos del cliente (reunión nov 2026, implementado)

- **Mis datos**: obligatorios nombre, apellido, DNI/CUIL (7-8 dígitos o
  CUIL con verificador) y **celular verificado**. De fecha de nacimiento
  para abajo es opcional. Celular = código de área sin 0 + número sin 15
  (10 dígitos); se verifica con un código de 6 dígitos por **WhatsApp**
  (WhatsApp Cloud API de Meta, `whatsapp.service.ts`; sin `WHATSAPP_*` va a
  los logs; `SKIP_PHONE_VERIFICATION=true` solo pruebas). Endpoints
  `POST /auth/me/celular` y `/auth/me/celular/verificar` (5 intentos por
  código, vence a los 10 min). `PATCH /auth/me` ya no cambia el celular.
- **Baja de cuenta** (`DELETE /auth/me`, `account.service.ts`): borra los
  datos personales, libera el mail y bloquea el login; no se borra la fila
  (pujas/compras). No se puede con crédito, liderando un lote o con
  pendientes.
- **Validaciones**: largos máximos y formatos en todos los formularios,
  iguales en `backend/src/schemas/comunes.ts` y
  `frontend-react/src/services/validaciones.ts` (cambiar las dos).
- **Sistema de créditos configurable** (`settings` tabla clave/JSON,
  `settings.service.ts`, Admin → `/admin/configuracion`): `CREDITO`
  (como antes), `SIN_CREDITO` (no pide ni descuenta nada) o `GARANTIA`
  (alcanza con el % de la oferta; se reserva y se descuenta ese %). Es
  global. Ahí también se editan los datos de transferencia (+ CUIT).
- **Reintegro**: pide además titular de la cuenta y CUIT/CUIL.
- **Controles del martillero en vivo** (`martillero.service.ts`):
  `PATCH /subastas/:id/lotes/:lotId/vivo` (precio actual, ganador entre los
  que ofertaron, incremento, próxima mínima a mano en `lots.next_min_bid`,
  que se borra con la próxima oferta), `POST /subastas/:id/pujas/:bidId/anular`
  (`bids.voided_at`; recalcula precio/ganador) y
  `POST /subastas/:id/siguiente-lote`. Adjudicar usa `leader_id` y
  `current_price` del lote (no la puja más alta).
- **Moderación** (`auction_sanctions`, por remate): SILENCIADO (no chatea)
  y EXPULSADO (no entra, no oferta, no chatea); desde el chat de la sala
  (staff) y se quitan en el panel. Socket `auction:sanction` y `bid:voided`;
  los mensajes de chat traen `userId` y `bidId`.
- **Sala**: "Ver catálogo" abre en otra pestaña; el monto se resetea al
  cambiar de remate/lote; pantalla completa incluye la barra de oferta
  (en iPhone Safari solo el video); − rojo / + verde.
- Sin "¿Tenés bienes para vender?" en login/registro; cada vista arranca
  arriba (`ScrollArriba`).

## Segunda reunión con el cliente (nov 2026, implementado)

- **Subastas ocultas**: `auctions.published` (se crean ocultas; las que
  existían quedaron publicadas en la migración 0013). El público no las ve
  (404, ni en listas ni en la sala); el admin las lista con
  `GET /subastas?ocultas=1` y las publica/oculta desde Editar subasta.
  Reglas en `services/visibilidad.ts`.
- **Precio base interno**: el público ve "SIN BASE": la API pública no manda
  `startingPrice` y `currentPrice` es null hasta la primera oferta (también
  en la sala). La **primera oferta mínima es la base** (`minNextBidOf`:
  sin líder → precio actual = base; con líder → + incremento).
- **Lotes "bis"**: `lots.bis` (único `auction+number+bis`); el bis exige que
  exista su número y va después de él (`ORDEN_LOTES`). Front: "12 BIS".
- **Lote anterior**: `POST /subastas/:id/lote-anterior` (y siguiente) en el
  orden del catálogo.
- **Apertura al llegar la hora**: `apertura.service.ts` con un timer al
  horario de la próxima (sin consultar la base cada 15 s) pasa a ACTIVA las publicadas PROXIMA cuyo horario pasó hace menos de 12 h (además
  de abrirse con OBS). El front ya la muestra activa al llegar a cero.
- **Chat**: privados usuario ↔ martillero (`chat_messages.private_user_id`;
  socket `chat:message` con `privado: true` o `paraUserId`; salas
  `auction:<id>:staff` y `auction:<id>:u:<userId>`); el panel los ve en
  `GET/POST /subastas/:id/privados`. Los mensajes traen `staff` (martillero
  /admin destacado).
- **Personas** (`/admin/usuarios`, martillero/admin): lista con filtros,
  ficha con datos editables, compras y ofertas. El rol solo lo cambia un
  admin (no a sí mismo); un martillero no edita admins.
- **Favoritos** (`lot_favorites`, `/api/favoritos`, página `/favoritos`,
  corazón en las tarjetas).
- Catálogo: sin "Cierre", número de lote más grande, botón "Ver lote", visor
  más grande y foto sola a pantalla completa. Header: logo más grande. Home:
  "Quiero" más grande. Sala: precio actual con la fuente de "SE VENDE EN".
  Lote nuevo: se le pueden subir fotos al crearlo.

## Pendiente de seguridad antes de producción

La contraseña de Neon (`neondb_owner`, ramas dev y production), el
`JWT_SECRET` y el `RTMP_AUTH_SECRET` de Railway quedaron pegados en un chat
durante el setup: rotarlos antes de tener usuarios reales. Las cuentas del
seed (`admin1234` / `user1234`) solo existen en la rama dev.

## Estructura del repo

```
backend/          API Node.js + Express + TypeScript (completa)
frontend/          Sitio original en Angular (diseño fuente, no se toca más
                   salvo bugs — es la referencia visual para el port a React)
frontend-react/    Migración a React en curso/completa (ver estado abajo)
```

## Backend (`backend/`)

- Node.js + Express + TypeScript + Drizzle ORM + PostgreSQL (se eligió
  Drizzle en vez de Prisma porque el binario de Prisma se descarga de un
  CDN bloqueado por el proxy de egress del sandbox — no es una preferencia,
  fue forzado por el entorno).
- Auth JWT (jsonwebtoken + bcryptjs), validación con zod, uploads con
  multer (local disk por ahora — falta migrar a S3/Cloudinary en prod).
- Pujas en vivo: Socket.io + REST comparten la misma lógica
  (`realtime.service.ts` → `placeBidAndBroadcast`), con control de
  concurrencia optimista en `bid.service.ts` (retry loop sobre UPDATE
  condicional) para evitar carreras entre pujas simultáneas.
- Video en vivo: proxy autenticado hacia el `rtsp-manager` de Francis
  (microservicio sin auth propia) — ver `src/services/live.service.ts` y
  `src/controllers/live.controller.ts`. Hay un bug de concurrencia
  documentado en el README del backend, es de ese repo externo, no de acá.
- Variables de entorno: ver `.env.example` (incluye datos de transferencia,
  JWT secret, DB, SMTP, URLs del rtsp-manager).

## Frontend React (`frontend-react/`)

Vite + React 19 + TypeScript + react-router-dom v7. CSS Modules
(`*.module.scss`) por componente, para replicar el `ViewEncapsulation` de
Angular (estilos scoped por componente) y evitar colisiones de clases
globales entre secciones que reutilizan nombres como `.btn-negro`,
`.sub-card`, `.pill`, etc.

### Rediseño de Figma (oct 2026, implementado)

La diseñadora rehízo la web en Figma (archivo `hrHkuqxusvk9KpuzY8bUhM`,
página "Web", 8 pantallas de escritorio a 1440 px; no hay diseño mobile
final). Las pantallas sin diseño final (login, registro, recuperar
contraseña, validar mail, datos, perfil, créditos, comprobante, reintegro,
sala en vivo, cómo participar y las internas de admin/martillero) se
rediseñaron en la misma línea visual usando los wireframes de la página
"Wireframe" del Figma solo como guía de contenido (nov 2026); revisarlas
con la diseñadora.
**Objetivo: fidelidad al Figma** (ya no al Angular, que queda solo como
referencia histórica). Se verificó comparando capturas de Playwright contra
los renders de Figma sección por sección (2–10 % de píxeles distintos,
casi todo por datos reales y la fuente Nugros).

- Base compartida: `src/styles/_tokens.scss` (colores, fuentes Akatab /
  Instrument Serif / Nugros, mixins `contenedor`, `tablet`, `mobile`,
  `titulo-display`, `fondo-patron`), `components/ui/` (`Boton` con
  variantes y prop `flecha`, `Etiqueta`, `Iconos` + `REDES`),
  `components/secciones/` (`BannerRedes`, `SeccionVender` → `POST
  /api/contacto`, `SubastaDestacada`, `PreguntasFrecuentes`),
  `TarjetaSubasta`, `components/lotes/` (`TarjetaLote`, `VisorLote` =
  pop-up de fotos accesible), `components/ui/Campo` (input subrayado con
  etiqueta y error), `Aviso` (ok/error), `EstadoPastilla`,
  `components/auth/PantallaAuth` (layout de login/registro/etc.). Assets
  en `public/assets/figma/`.
- "Confían en nosotros" (Home) es un carrusel CSS automático (pausa con
  hover, quieto con `prefers-reduced-motion`).
- Martilleros: Gonzalo Lovera y Emiliano Lovera (`SubastaDestacada`);
  matrículas pendientes (todavía no las tienen), vacías no se muestran.
- Fuente: solo Google Fonts (pedido del cliente: nada pago). Nugros no se
  usa; si la diseñadora elige otra de Google, cambiar `$font-destacada`.
- Créditos: no hay QR de pago (el backend solo da alias/CBU/titular).
- Header: barra gris solo en `/`, `/quiero-comprar`, `/quiero-vender`; en
  el resto, fondo claro con línea abajo (`RUTAS_BARRA_GRIS`).
- Pantallas: Home, Todas las subastas (`/subastas`: activa → próximas →
  terminadas), Catálogo (DetalleSubasta), Quiénes somos, Quiero comprar,
  Quiero vender, Contactanos (formulario → `POST /api/contacto`, guarda en
  `contact_messages` y avisa a `CONTACT_EMAIL`).
- Pendiente de la diseñadora / cliente: matrícula de los martilleros; si los lotes llevan categoría (hoy la
  tarjeta muestra el precio base); respuestas de
  3 de las 4 preguntas de Home (borradores en `content/participar.ts`);
  textos de relleno de las tarjetas de Quiero comprar.
- `hero-lineas.svg` está reconstruido a mano desde el render (no es export
  de Figma); el resto de los assets son exports originales.
- Herramientas de comparación: token de Figma en `figma-token.txt`
  (gitignored, nunca imprimirlo), API REST `/v1/files/:key/nodes` y
  `/v1/images/:key`; el conector MCP de Figma tiene una cuota mensual muy
  baja en el plan Starter.

### `AuthContext` (`src/services/AuthContext.tsx`) y `api.ts`

Auth real contra el backend (JWT): `login` → `POST /api/auth/login`, el
token se guarda en `localStorage` (`authToken`) y `src/services/api.ts` lo
manda como `Authorization: Bearer`. Al cargar la app se valida con
`GET /auth/me`. Expone `user` (con `creditBalance`), `currentUser` (nombre
para el header), `loading`, y `login/register/updateUserData` (async).

Ya conectadas al backend: Login, Registro, ValidarMail (`?token=` del mail
+ reenviar), ForgotPassword (`?token=` → nueva contraseña), DatosUsuario
(`PATCH /auth/me`), PanelUsuario (datos, saldo y `GET /compras/mias`).
El avatar sigue siendo local (el backend no guarda avatar todavía).

En dev, Vite proxea `/api`, `/uploads` y `/socket.io` a `localhost:4000`
(`vite.config.ts`); `FRONTEND_URL` del backend apunta a `localhost:5173`.

### Sala en vivo (`SubastaActiva` + `src/services/useAuctionRoom.ts`)

Conectada al Socket.io del backend. Con sesión se puja y chatea; sin
sesión solo se entra con pase de invitado (`?pase=`), si no redirige a
`/registro`. Lo que le falta al usuario para pujar (datos, crédito, mail
verificado) se muestra en el panel antes de ofertar. Eventos (documentados también en
`backend/src/sockets/bidding.socket.ts`):

- cliente → `auction:join`, `auction:leave`, `bid:place`, `chat:message`
- servidor → `auction:state` (al entrar), `chat:history`, `bid:new`,
  `chat:message`, `lot:change`, `lot:sold`, y `bid:error` / `chat:error` /
  `auction:error` al socket que falló

Lote en remate: `auctions.current_lot_id` (migración 0003). Lo mueve el
martillero con `PATCH /api/subastas/:id/lote-actual { lotId }`; si es null
se usa el primer lote sin vender. Al cerrar un lote
(`POST /api/compras/cerrar-lote/:lotId`) la sala recibe `lot:sold` y avanza
sola al siguiente. Solo se puede pujar al lote en remate.

Video: `components/LivePlayer` reproduce HLS con hls.js contra el proxy
autenticado del backend (`/api/subastas/:id/vivo/hls/index.m3u8`, manda el
JWT en cada request; sin sesión muestra "Iniciá sesión para ver..."). Si la
cámara recién se prendió o se corta, reintenta solo cada 4 s. Cuando el
martillero prende/apaga la cámara la sala recibe el `cameraId` por
`lot:change` y el reproductor arranca/para solo.

Panel del martillero: `/subastas/:id/martillero` (solo MARTILLERO/ADMIN;
link desde la sala). Abrir/finalizar subasta, poner un lote en remate,
adjudicar al mejor postor y prender/apagar la cámara (nombre + URL rtsp).
Es una pantalla interna nueva, sin diseño de la diseñadora.

Créditos (opción elegida: reservar mientras va ganando): `lots.leader_id`
guarda quién va ganando. Lo reservado de un usuario = suma del precio
actual de los lotes sin vender que lidera en subastas PROXIMA/ACTIVA (se
calcula en `credit.service.ts`, no hay tabla de reservas). Disponible =
saldo - reservado. Al pujar se valida contra el disponible con la fila del
usuario bloqueada (`FOR UPDATE`); si ya lideraba ese lote, su reserva ahí
se reemplaza por la nueva puja. Ser superado libera la reserva; adjudicar
descuenta el monto del saldo; finalizar/cancelar la subasta libera lo que
quedó sin adjudicar. `/auth/me` devuelve `heldCredit` y `availableCredit`.

Reglas de ingreso (diagrama + pedido del cliente): a la sala (socket y
video) se entra con sesión **o** con un pase de invitado de esa subasta
(`auction_passes`, `pass.service.ts`; el front lo lee de `?pase=`). Pujar
pide sesión + datos completos (`isProfileComplete`: nombre, apellido,
DNI/CUIL y celular verificado) + crédito según el modo de créditos. El
seed deja a `usuario@test.com` con datos completos.

Las pujas y mensajes propios **no** se agregan localmente: vuelven por el
socket a toda la sala (si no, se duplican).

Probado end-to-end (28 checks de auth + sala con dos clientes, 9 de
cámara/proxy de video, y la UI en el navegador) contra un Postgres
embebido (PGlite) y un rtsp-manager falso (misma API `/streams`, ffmpeg con
patrón de prueba publicando HLS como nginx con `hls_nested on`), porque no
había Docker.

## Pendiente / próximos pasos

**Checklist para producción con el cliente** (cuentas, variables, datos y
decisiones): `docs/pendientes-produccion.md`. Mantenerlo al día.

1. Probar todo de punta a punta en producción (Vercel + Railway) con
   subastas reales cargadas y una transmisión real de OBS.
2. Probar el video con el rtsp-manager real de Francis (solo se probó con
   uno falso) y la cámara chica del martillero en la sala (sigue siendo
   placeholder: hoy hay una sola cámara por subasta).
3. Revisión conjunta del rediseño de Figma con la diseñadora (ver
   pendientes en "Rediseño de Figma").
4. Decidir contenido real para `/como-participar` y `/faq` (hoy vacíos en
   ambos frontends).
5. Mirar en el navegador los pedidos de dic 2026 (ver "Pedidos de Gian
   (dic 2026, implementados)"): pasan tsc, lint, build y los tests del
   backend, pero la corrida agendada no pudo abrir los previews. Sobre todo
   el panel del martillero (chat, cámara de otro martillero, carrusel) y la
   lista de últimos adjudicados en el celular.
6. Servidor TURN para la cámara (`WEBRTC_ICE_SERVERS`): decidido para
   producción, no ahora.
7. Opcional: si Gian consigue acceso de escritura al repo `rtsp-manager`,
   arreglar el bug de concurrencia documentado en `backend/README.md`.
