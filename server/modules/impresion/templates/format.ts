/**
 * Utilidades puras de formato de texto para tickets (`docs/modulo-impresion.md` §4.4).
 * Solo presentación: el dinero llega en centavos ya calculado por Ventas.
 */

/** `$1,313.20` a partir de centavos enteros. */
export function money(cents: number): string {
  const value = Math.trunc(cents);
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);
  const pesos = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const rem = String(abs % 100).padStart(2, "0");
  return `${sign}$${pesos}.${rem}`;
}

/** Recorta a `cols`; si no cabe, termina en `...`. */
export function truncate(text: string, cols: number): string {
  if (cols <= 0) return "";
  if (text.length <= cols) return text;
  if (cols <= 3) return text.slice(0, cols);
  return `${text.slice(0, cols - 3)}...`;
}

export function center(text: string, cols: number): string {
  const clipped = truncate(text, cols);
  const pad = Math.max(0, Math.floor((cols - clipped.length) / 2));
  return `${" ".repeat(pad)}${clipped}`;
}

export function leftRight(left: string, right: string, cols: number): string {
  const rightText = truncate(right, cols);
  const available = Math.max(0, cols - rightText.length - 1);
  const leftText = truncate(left, available);
  const gap = Math.max(1, cols - leftText.length - rightText.length);
  return `${leftText}${" ".repeat(gap)}${rightText}`;
}

/** Parte por palabras respetando `\n` explícitos. */
export function wrap(text: string, cols: number): string {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    if (paragraph.length <= cols) {
      lines.push(paragraph);
      continue;
    }
    let current = "";
    for (const word of paragraph.split(/\s+/)) {
      if (!current) {
        current = word;
      } else if (current.length + 1 + word.length <= cols) {
        current += ` ${word}`;
      } else {
        lines.push(current);
        current = word;
      }
    }
    if (current) lines.push(current);
  }
  return lines.join("\n");
}

export function divider(cols: number): string {
  return "-".repeat(cols);
}

/**
 * `2x Hamburguesa` con continuación indentada 3 espacios si excede el ancho.
 */
export function qtyName(qty: number, name: string, cols: number): string {
  const head = `${qty}x ${name}`;
  if (head.length <= cols) return head;
  const wrapped = wrap(head, cols);
  const [first, ...rest] = wrapped.split("\n");
  return [first, ...rest.map((line) => `   ${line}`)].join("\n");
}

/** `dd/mm/aa` */
export function formatDateShort(date: Date): string {
  const dd = String(date.getDate()).padStart(2, "0");
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const yy = String(date.getFullYear() % 100).padStart(2, "0");
  return `${dd}/${mm}/${yy}`;
}

/** `dd/mm/aa hh:mm` */
export function formatDateTimeShort(date: Date): string {
  return `${formatDateShort(date)} ${formatTime(date)}`;
}

/** `hh:mm` */
export function formatTime(date: Date): string {
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

/** `dd/mm/yyyy hh:mm:ss` */
export function formatDateTimeLong(date: Date): string {
  const dd = String(date.getDate()).padStart(2, "0");
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const yyyy = date.getFullYear();
  const hh = String(date.getHours()).padStart(2, "0");
  const min = String(date.getMinutes()).padStart(2, "0");
  const ss = String(date.getSeconds()).padStart(2, "0");
  return `${dd}/${mm}/${yyyy} ${hh}:${min}:${ss}`;
}
