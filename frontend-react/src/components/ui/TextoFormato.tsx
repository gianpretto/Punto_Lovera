import { Fragment, type ReactNode } from 'react';
import styles from './TextoFormato.module.scss';

// Negrita, cursiva y listas en la descripción de los lotes: el admin escribe
// **negrita** y *cursiva* (botones B / I en Nuevo/Editar lote), y los
// renglones que empiezan con "- " son ítems de una lista. Acá se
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

// Renglón de lista: "- algo" (o "• algo", si lo pegan de otro lado)
const ITEM = /^\s*[-•](?:\s+(.*))?$/;

/** Texto con **negrita**, *cursiva* y listas (sin las marcas). */
export default function TextoFormato({ texto }: { texto: string }) {
  // Tramos seguidos de texto o de lista
  const tramos: { lista: boolean; renglones: string[] }[] = [];
  for (const renglon of texto.split('\n')) {
    const item = ITEM.exec(renglon);
    const contenido = item ? (item[1] ?? '').trim() : renglon;
    if (item && !contenido) continue; // guion solo, sin nada escrito
    const ultimo = tramos[tramos.length - 1];
    if (ultimo && ultimo.lista === !!item) ultimo.renglones.push(contenido);
    else tramos.push({ lista: !!item, renglones: [contenido] });
  }
  // <span> con rol de lista y no <ul>: se usa adentro de un <p>
  return (
    <Fragment>
      {tramos.map((t, i) =>
        t.lista ? (
          <span key={i} role="list" className={styles.lista}>
            {t.renglones.map((r, j) => (
              <span key={j} role="listitem" className={styles.item}>
                {formatear(r, `l${i}-${j}`)}
              </span>
            ))}
          </span>
        ) : (
          <Fragment key={i}>{formatear(t.renglones.join('\n'), `f${i}`)}</Fragment>
        ),
      )}
    </Fragment>
  );
}
