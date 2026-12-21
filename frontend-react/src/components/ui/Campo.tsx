import { useId, useState, type InputHTMLAttributes } from 'react';
import styles from './Campo.module.scss';

// Campo de formulario del rediseño: etiqueta en negrita arriba y el input
// subrayado (sin caja), como en Contactanos / SeccionVender. El mensaje de
// error queda debajo, enlazado con aria-describedby.
// Las contraseñas llevan un ojo para mostrarlas / ocultarlas.
//  - tono 'claro':  para fondos claros (texto #2e2d2b, foco verde)
//  - tono 'oscuro': para fondos oscuros o verdes (texto y línea claros)
interface Props extends Omit<InputHTMLAttributes<HTMLInputElement>, 'className'> {
  etiqueta: string;
  /** Mensaje de error; si viene, el campo se marca como inválido */
  error?: string;
  tono?: 'claro' | 'oscuro';
  className?: string;
}

export default function Campo({ etiqueta, error, tono = 'claro', className, id, type, ...input }: Props) {
  const idAuto = useId();
  const idCampo = id ?? idAuto;
  const idError = `${idCampo}-error`;
  const esPassword = type === 'password';
  const [visible, setVisible] = useState(false);

  const control = (
    <input
      id={idCampo}
      type={esPassword && visible ? 'text' : type}
      aria-invalid={error ? true : undefined}
      aria-describedby={error ? idError : undefined}
      {...input}
    />
  );

  return (
    <div className={[styles.campo, styles[tono], error ? styles.invalido : '', className ?? ''].join(' ')}>
      <label htmlFor={idCampo}>{etiqueta}</label>
      {esPassword ? (
        <div className={styles.conOjo}>
          {control}
          <button
            type="button"
            className={styles.ojo}
            onClick={() => setVisible((v) => !v)}
            aria-label={visible ? 'Ocultar contraseña' : 'Mostrar contraseña'}
            title={visible ? 'Ocultar contraseña' : 'Mostrar contraseña'}
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
              <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
              <circle cx="12" cy="12" r="3" />
              {visible && <path d="M4 20 20 4" />}
            </svg>
          </button>
        </div>
      ) : (
        control
      )}
      {error && (
        <p id={idError} className={styles.error}>
          {error}
        </p>
      )}
    </div>
  );
}
