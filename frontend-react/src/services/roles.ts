import type { User, UserRole } from './AuthContext';

// Roles como se muestran (dic 2026). En la base ADMIN es el más alto:
// "Martillero" (todo); MARTILLERO es "Moderador": administra subastas, lotes
// y personas y modera el chat, pero no conduce el remate. El backend valida
// lo mismo (services/visibilidad.ts → conduceRemate).
export const NOMBRE_ROL: Record<UserRole, string> = {
  USER: 'Usuario',
  MARTILLERO: 'Moderador',
  ADMIN: 'Martillero',
};

type ConRol = Pick<User, 'role'> | null | undefined;

/** Cámara, lote en remate, adjudicar, corregir en vivo, abrir/finalizar */
export const conduceRemate = (user: ConRol) => user?.role === 'ADMIN';
