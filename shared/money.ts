/**
 * Helpers puros de dinero en centavos enteros MXN (RN-DAT-01, RT-04).
 *
 * Sin estado ni lógica de negocio: solo conversión, redondeo `half-up`,
 * aritmética entera y formateo de presentación.
 */

export const MXN_CURRENCY = "MXN";

/** Valida que un importe sea un entero seguro de centavos. */
export function assertIntegerCents(value: number, name = "amountCents"): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new RangeError(`${name} debe ser un entero de centavos.`);
  }
  return value;
}

/**
 * Desplaza el punto decimal usando la representación decimal del número.
 * Evita errores binarios del tipo `10.005 * 100 = 1000.4999999999999`.
 */
function shiftDecimal(value: number, places: number): number {
  const sign = value < 0 ? -1 : 1;
  const [mantissa, exponent] = Math.abs(value).toString().split("e");
  const shifted = Number(`${mantissa}e${(exponent ? Number(exponent) : 0) + places}`);
  return sign * shifted;
}

/**
 * Redondeo `half-up` (empate alejándose de cero, estándar decimal ROUND_HALF_UP).
 * Normaliza a 15 dígitos significativos para corregir ruido binario de floats.
 */
export function roundHalfUp(value: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new RangeError("roundHalfUp requiere un número finito.");
  }
  const sign = value < 0 ? -1 : 1;
  const normalized = Number(Math.abs(value).toPrecision(15));
  const rounded = sign * Math.floor(normalized + 0.5);
  return rounded === 0 ? 0 : rounded;
}

/** Convierte pesos (decimales para captura/migración) a centavos enteros con `half-up`. */
export function toCents(pesos: number): number {
  if (typeof pesos !== "number" || !Number.isFinite(pesos)) {
    throw new RangeError("toCents requiere un número finito.");
  }
  return roundHalfUp(shiftDecimal(pesos, 2));
}

/** Convierte centavos enteros a pesos para presentación. */
export function fromCents(cents: number): number {
  return assertIntegerCents(cents) / 100;
}

/** Suma de importes enteros en centavos. */
export function sumCents(amounts: readonly number[]): number {
  let total = 0;
  for (const amount of amounts) {
    total += assertIntegerCents(amount);
  }
  return total;
}

/** Porcentaje de un importe en centavos, con redondeo `half-up`. */
export function percentOfCents(amountCents: number, percent: number): number {
  assertIntegerCents(amountCents);
  if (typeof percent !== "number" || !Number.isFinite(percent)) {
    throw new RangeError("percentOfCents requiere un porcentaje finito.");
  }
  return roundHalfUp(shiftDecimal(amountCents * percent, -2));
}

/** IVA de un subtotal en centavos a la tasa en puntos porcentuales (16 = 16 %). */
export function taxCents(subtotalCents: number, ivaRatePct: number): number {
  return percentOfCents(subtotalCents, ivaRatePct);
}

/** Subtotal + IVA en centavos enteros. */
export function totalWithTaxCents(subtotalCents: number, ivaRatePct: number): number {
  return assertIntegerCents(subtotalCents) + taxCents(subtotalCents, ivaRatePct);
}

export type FormatMoneyOptions = {
  currency?: string;
  locale?: string;
};

/** Formatea centavos enteros como moneda para presentación (nunca para dominio). */
export function formatMoney(cents: number, options: FormatMoneyOptions = {}): string {
  assertIntegerCents(cents);
  const currency = options.currency ?? MXN_CURRENCY;
  const locale = options.locale ?? "es-MX";
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(cents / 100);
}
