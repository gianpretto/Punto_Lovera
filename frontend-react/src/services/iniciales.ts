/** "Gian Pretto" → "GP" (círculo del perfil cuando no hay foto) */
export const iniciales = (nombre = '', apellido = '') =>
  `${nombre.trim().charAt(0)}${apellido.trim().charAt(0)}`.toUpperCase();
