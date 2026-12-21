// Punto Lovera — modelo de datos (Drizzle ORM)
// Casa de remates: subastas de comercios y maquinaria, con pujas en vivo,
// sistema de créditos por comprobante de transferencia (sin pasarela de
// pago), y chat en la sala de subasta activa.
import { randomUUID } from 'crypto';
import {
  boolean,
  date,
  decimal,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';

// Roles (dic 2026): ADMIN se muestra como "Martillero" (todo) y MARTILLERO
// como "Moderador" (administra, pero no conduce el remate). Ver conduceRemate.
export const userRoleEnum = pgEnum('user_role', ['USER', 'MARTILLERO', 'ADMIN']);
export const auctionStatusEnum = pgEnum('auction_status', ['PROXIMA', 'ACTIVA', 'FINALIZADA', 'CANCELADA']);
export const voucherStatusEnum = pgEnum('voucher_status', ['PENDIENTE', 'APROBADO', 'RECHAZADO']);

const id = () => uuid('id').primaryKey().$defaultFn(() => randomUUID());

// ---------- Usuarios ----------

export const users = pgTable('users', {
  id: id(),
  email: text('email').notNull().unique(),
  // Null en las cuentas creadas con "Continuar con Google" (pueden ponerse
  // una contraseña después con "Olvidé mi contraseña")
  passwordHash: text('password_hash'),
  // "sub" de Google: identifica la cuenta de Google vinculada (login con Google)
  googleId: text('google_id').unique(),
  firstName: text('first_name').notNull(),
  lastName: text('last_name').notNull(),
  // Celular: código de área (sin el 0) y número (sin el 15), 10 dígitos en
  // total como en Argentina. Se verifica con un código por WhatsApp.
  phoneAreaCode: text('phone_area_code'),
  phone: text('phone'),
  phoneVerified: boolean('phone_verified').notNull().default(false),
  // Código de verificación del celular (hash SHA-256, como los tokens)
  phoneCodeHash: text('phone_code_hash'),
  phoneCodeExpiry: timestamp('phone_code_expiry'),
  phoneCodeAttempts: integer('phone_code_attempts').notNull().default(0),
  // DNI (7-8 dígitos) o CUIL (11 dígitos)
  dni: text('dni'),

  // Datos personales que se completan en /datos (DatosUsuario)
  birthDate: date('birth_date'),
  address: text('address'),
  city: text('city'),
  province: text('province'),
  zipCode: text('zip_code'),

  role: userRoleEnum('role').notNull().default('USER'),

  emailVerified: boolean('email_verified').notNull().default(false),
  verificationToken: text('verification_token').unique(),
  verificationSentAt: timestamp('verification_sent_at'),

  // Versión de las sesiones: va dentro del JWT y al subirla (cambio o
  // recuperación de contraseña, baja) todos los tokens anteriores dejan de valer
  sessionVersion: integer('session_version').notNull().default(0),

  resetToken: text('reset_token').unique(),
  resetTokenExpiry: timestamp('reset_token_expiry'),

  // Saldo de créditos disponible para pujar (se acredita cuando un admin
  // aprueba un comprobante subido en /creditos)
  creditBalance: decimal('credit_balance', { precision: 12, scale: 2 }).notNull().default('0'),

  // Cuenta dada de baja por el usuario: los datos personales se borran y no
  // puede volver a entrar; las pujas y compras quedan (son registros del remate)
  deletedAt: timestamp('deleted_at'),

  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

// ---------- Configuración general (la edita el admin) ----------

// Clave/valor en JSON: modo de créditos, datos de transferencia, etc.
// (settings.service.ts define las claves y sus valores por defecto)
export const settings = pgTable('settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

// ---------- Subastas y lotes ----------

export const auctions = pgTable('auctions', {
  id: id(),
  title: text('title').notNull(),
  description: text('description').notNull(),
  location: text('location').notNull(),
  coverImageUrl: text('cover_image_url'),
  startsAt: timestamp('starts_at').notNull(),
  status: auctionStatusEnum('status').notNull().default('PROXIMA'),
  // Publicada: la ve el público. Se crea oculta para que el admin la vaya
  // completando y la publique cuando esté lista (pedido del cliente, nov 2026).
  published: boolean('published').notNull().default(false),
  // Archivada: fuera de todas las listas sin perder los datos (al archivar
  // también se oculta). Null = no archivada.
  archivedAt: timestamp('archived_at'),

  // cameraId del stream en rtsp-manager (Francis), cuando la subasta tiene
  // cámara en vivo activa. Null = sin video, solo chat/pujas.
  cameraId: text('camera_id'),

  // Lote que se está rematando ahora en la sala en vivo. Lo mueve el
  // martillero (PATCH /subastas/:id/lote-actual) y avanza solo al cerrar un
  // lote. Null = todavía no se eligió: se usa el primer lote sin vender.
  // Sin FK a lots para no armar una referencia circular auctions <-> lots.
  currentLotId: uuid('current_lot_id'),

  createdById: uuid('created_by_id').references(() => users.id),

  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

export const lots = pgTable(
  'lots',
  {
    id: id(),
    auctionId: uuid('auction_id')
      .notNull()
      .references(() => auctions.id, { onDelete: 'cascade' }),

    number: integer('number').notNull(),
    // "1 bis": lote agregado a último momento con el mismo número que otro
    // (uno solo por número), para que coincida con la lista en papel
    bis: boolean('bis').notNull().default(false),
    title: text('title').notNull(),
    description: text('description').notNull(),
    // 0 = sin precio base: la primera oferta mínima es el incremento
    startingPrice: decimal('starting_price', { precision: 12, scale: 2 }).notNull(),
    currentPrice: decimal('current_price', { precision: 12, scale: 2 }).notNull(),
    bidIncrement: decimal('bid_increment', { precision: 12, scale: 2 }).notNull().default('1000'),
    sold: boolean('sold').notNull().default(false),
    // Cuándo se adjudicó (lista "últimos adjudicados" de la sala)
    soldAt: timestamp('sold_at'),
    // Próxima oferta mínima que fijó el martillero a mano (en vivo). Si está,
    // reemplaza a precio actual + incremento; se borra con la próxima oferta.
    nextMinBid: decimal('next_min_bid', { precision: 12, scale: 2 }),

    // Quién va ganando (la puja más alta). Sirve para reservar crédito: el
    // precio actual de los lotes que un usuario lidera queda retenido de
    // su saldo (ver credit.service.ts).
    leaderId: uuid('leader_id').references(() => users.id),
    // Va ganando un postor de sala (oferta tomada por el martillero, ver
    // floorBidders). Excluye a leaderId: uno de los dos o ninguno.
    leaderFloorBidderId: uuid('leader_floor_bidder_id').references(() => floorBidders.id),

    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [unique('lots_auction_number_bis_unique').on(table.auctionId, table.number, table.bis)]
);

export const lotImages = pgTable('lot_images', {
  id: id(),
  lotId: uuid('lot_id')
    .notNull()
    .references(() => lots.id, { onDelete: 'cascade' }),
  url: text('url').notNull(),
  position: integer('position').notNull().default(0),
});

// ---------- Pases de invitado (link temporal para mirar sin cuenta) ----------

export const auctionPasses = pgTable('auction_passes', {
  id: id(),
  auctionId: uuid('auction_id')
    .notNull()
    .references(() => auctions.id, { onDelete: 'cascade' }),
  token: text('token').notNull().unique(),
  // Para quién es (ej: "Dueño del local"), lo ve el martillero
  label: text('label').notNull(),
  expiresAt: timestamp('expires_at').notNull(),
  revokedAt: timestamp('revoked_at'),
  lastUsedAt: timestamp('last_used_at'),
  createdById: uuid('created_by_id').references(() => users.id),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

// ---------- Consultas del formulario de contacto ----------
// "¿Tenés bienes para vender?" (Home, Quiénes somos, Quiero vender) y la
// página Contactanos. Se guardan siempre (aunque falle el mail al equipo).

export const contactMessages = pgTable('contact_messages', {
  id: id(),
  name: text('name').notNull(),
  email: text('email').notNull(),
  phone: text('phone'),
  message: text('message').notNull(),
  // Desde dónde se mandó (ej: "home", "quiero-vender", "contactanos")
  source: text('source'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

// ---------- Pujas ----------

export const bids = pgTable('bids', {
  id: id(),
  lotId: uuid('lot_id')
    .notNull()
    .references(() => lots.id, { onDelete: 'cascade' }),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id),
  amount: decimal('amount', { precision: 12, scale: 2 }).notNull(),
  // Oferta de un postor de sala: la cargó el martillero (userId = él) a
  // nombre de ese postor
  floorBidderId: uuid('floor_bidder_id').references(() => floorBidders.id),
  // Oferta anulada por el martillero (ej: alguien que oferta en joda): no
  // cuenta para el precio ni para quién va ganando, pero queda registrada
  voidedAt: timestamp('voided_at'),
  voidedById: uuid('voided_by_id'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

// ---------- Postores de sala (pedido del cliente, dic 2026) ----------
// Nombres que carga el martillero en su panel para tomar ofertas a su
// nombre (botón "Ofertar"). En el chat salen como "Pedro (sala)".

export const floorBidders = pgTable('floor_bidders', {
  id: id(),
  auctionId: uuid('auction_id')
    .notNull()
    .references(() => auctions.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

// ---------- Lotes favoritos de cada usuario ----------

export const lotFavorites = pgTable(
  'lot_favorites',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    lotId: uuid('lot_id')
      .notNull()
      .references(() => lots.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.lotId] })]
);

// ---------- Moderación de la sala (por remate) ----------

// SILENCIADO: no puede escribir en el chat. EXPULSADO: no puede entrar a la
// sala ni ofertar. Valen solo para esa subasta.
export const auctionSanctions = pgTable(
  'auction_sanctions',
  {
    id: id(),
    auctionId: uuid('auction_id')
      .notNull()
      .references(() => auctions.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    type: text('type').$type<'SILENCIADO' | 'EXPULSADO'>().notNull(),
    createdById: uuid('created_by_id').references(() => users.id),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [unique('auction_sanctions_unique').on(table.auctionId, table.userId, table.type)]
);

// ---------- Chat de la subasta en vivo ----------

export const chatMessages = pgTable('chat_messages', {
  id: id(),
  auctionId: uuid('auction_id')
    .notNull()
    .references(() => auctions.id, { onDelete: 'cascade' }),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id),
  text: text('text').notNull(),
  isOffer: boolean('is_offer').notNull().default(false),
  // En los mensajes de oferta: qué puja es (para tacharla si el martillero la anula)
  bidId: uuid('bid_id'),
  // Oferta de un postor de sala: su nombre (el chat muestra "Pedro (sala)")
  floorBidderName: text('floor_bidder_name'),
  // Mensaje privado entre un usuario y el martillero: lo ven solo ese
  // usuario (privateUserId) y el martillero/admins. Si lo escribe el
  // usuario, userId = privateUserId; si contesta el martillero, userId es él.
  privateUserId: uuid('private_user_id').references(() => users.id),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

// ---------- Créditos (comprobantes de transferencia) ----------

export const creditVouchers = pgTable('credit_vouchers', {
  id: id(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id),
  amount: decimal('amount', { precision: 12, scale: 2 }).notNull(),
  fileUrl: text('file_url').notNull(),
  status: voucherStatusEnum('status').notNull().default('PENDIENTE'),
  reviewedById: uuid('reviewed_by_id'),
  reviewedAt: timestamp('reviewed_at'),
  rejectionReason: text('rejection_reason'),

  createdAt: timestamp('created_at').notNull().defaultNow(),
});

// ---------- Reintegros (devolver crédito no usado) ----------

// El usuario pide que le devuelvan parte de su saldo a su cuenta bancaria.
// Mientras está PENDIENTE el monto queda reservado (credit.service.ts); el
// admin transfiere por fuera de la plataforma y lo aprueba (se descuenta
// del saldo) o lo rechaza con un motivo (se libera la reserva).
export const creditWithdrawals = pgTable('credit_withdrawals', {
  id: id(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id),
  amount: decimal('amount', { precision: 12, scale: 2 }).notNull(),
  cbu: text('cbu').notNull(),
  alias: text('alias'),
  // Titular de la cuenta destino y su CUIT/CUIL
  accountHolder: text('account_holder'),
  cuit: text('cuit'),
  // Motivo opcional que escribe el usuario
  reason: text('reason'),
  status: voucherStatusEnum('status').notNull().default('PENDIENTE'),
  reviewedById: uuid('reviewed_by_id'),
  reviewedAt: timestamp('reviewed_at'),
  rejectionReason: text('rejection_reason'),

  createdAt: timestamp('created_at').notNull().defaultNow(),
});

// ---------- Compras (historial en el panel de usuario) ----------

export const purchases = pgTable('purchases', {
  id: id(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id),
  lotId: uuid('lot_id')
    .notNull()
    .unique()
    .references(() => lots.id),
  reference: text('reference').notNull().unique(),
  totalAmount: decimal('total_amount', { precision: 12, scale: 2 }).notNull(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

// ---------- Relaciones (para poder usar db.query.x.findMany({ with: {...} })) ----------

export const usersRelations = relations(users, ({ many }) => ({
  bids: many(bids),
  vouchers: many(creditVouchers),
  withdrawals: many(creditWithdrawals),
  purchases: many(purchases),
  chatMessages: many(chatMessages),
}));

export const auctionsRelations = relations(auctions, ({ many, one }) => ({
  lots: many(lots),
  chatMessages: many(chatMessages),
  createdBy: one(users, { fields: [auctions.createdById], references: [users.id] }),
}));

export const lotsRelations = relations(lots, ({ one, many }) => ({
  auction: one(auctions, { fields: [lots.auctionId], references: [auctions.id] }),
  images: many(lotImages),
  bids: many(bids),
  purchase: one(purchases, { fields: [lots.id], references: [purchases.lotId] }),
}));

export const lotImagesRelations = relations(lotImages, ({ one }) => ({
  lot: one(lots, { fields: [lotImages.lotId], references: [lots.id] }),
}));

export const bidsRelations = relations(bids, ({ one }) => ({
  lot: one(lots, { fields: [bids.lotId], references: [lots.id] }),
  user: one(users, { fields: [bids.userId], references: [users.id] }),
  floorBidder: one(floorBidders, { fields: [bids.floorBidderId], references: [floorBidders.id] }),
}));

export const chatMessagesRelations = relations(chatMessages, ({ one }) => ({
  auction: one(auctions, { fields: [chatMessages.auctionId], references: [auctions.id] }),
  user: one(users, { fields: [chatMessages.userId], references: [users.id] }),
}));

export const creditVouchersRelations = relations(creditVouchers, ({ one }) => ({
  user: one(users, { fields: [creditVouchers.userId], references: [users.id] }),
}));

export const creditWithdrawalsRelations = relations(creditWithdrawals, ({ one }) => ({
  user: one(users, { fields: [creditWithdrawals.userId], references: [users.id] }),
}));

export const purchasesRelations = relations(purchases, ({ one }) => ({
  user: one(users, { fields: [purchases.userId], references: [users.id] }),
  lot: one(lots, { fields: [purchases.lotId], references: [lots.id] }),
}));

export const auctionSanctionsRelations = relations(auctionSanctions, ({ one }) => ({
  auction: one(auctions, { fields: [auctionSanctions.auctionId], references: [auctions.id] }),
  user: one(users, { fields: [auctionSanctions.userId], references: [users.id] }),
}));

export const lotFavoritesRelations = relations(lotFavorites, ({ one }) => ({
  user: one(users, { fields: [lotFavorites.userId], references: [users.id] }),
  lot: one(lots, { fields: [lotFavorites.lotId], references: [lots.id] }),
}));
