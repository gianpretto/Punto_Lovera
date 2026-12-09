import { Fragment, type ReactNode } from 'react';

// Negrita y cursiva en la descripción de los lotes: el admin escribe
// **negrita** y *cursiva* (botones B / I en Nuevo/Editar lote) y acá se
// arman <strong>/<em> con React. Nunca se interpreta HTML del usuario
// (sin dangerouslySetInnerHTML): todo lo demás queda como texto.

// **...** o *...* sin espacios pegados a los asteriscos ("* item" no es cursiva)
const MARCA = /\*\*(?!\s)([\s\S]+?)(?<!\s)\*\*|\*(?!\s)([^*]+?)(?<!\s)\*/g;

function formatear(texto: string, clave: string): ReactNode[] {
  const partes: ReactNode[] = [];
  let desde = 0;
  let i = 0;
  for (const m of texto.matchAll(MARCA)) {
    if (m.index > desde) partes.push(texto.slice(desde, m.index));
    const k = `${clave}-${i++}`;
    if (m[1] !== undefined) partes.push(<strong key={k}>{formatear(m[1], k)}</strong>);
    else partes.push(<em key={k}>{m[2]}</em>);
    desde = m.index + m[0].length;
  }
  if (desde < texto.length) partes.push(texto.slice(desde));
  return partes;
}

/** Texto con **negrita** y *cursiva* (sin las marcas). */
export default function TextoFormato({ texto }: { texto: string }) {
  return <Fragment>{formatear(texto, 'f')}</Fragment>;
}
