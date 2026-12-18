import { describe, expect, it } from "vitest";
import {
  assertIntegerCents,
  formatMoney,
  fromCents,
  percentOfCents,
  roundHalfUp,
  sumCents,
  taxCents,
  toCents,
  totalWithTaxCents,
} from "./money";

describe("roundHalfUp", () => {
  it("redondea empates hacia arriba en positivos", () => {
    expect(roundHalfUp(0.5)).toBe(1);
    expect(roundHalfUp(1.5)).toBe(2);
    expect(roundHalfUp(2.5)).toBe(3);
    expect(roundHalfUp(100.5)).toBe(101);
  });

  it("redondea empates alejándose de cero en negativos (ROUND_HALF_UP decimal)", () => {
    expect(roundHalfUp(-0.5)).toBe(-1);
    expect(roundHalfUp(-1.5)).toBe(-2);
    expect(roundHalfUp(-2.5)).toBe(-3);
  });

  it("redondea valores no empate al entero más cercano", () => {
    expect(roundHalfUp(0)).toBe(0);
    expect(roundHalfUp(1.4)).toBe(1);
    expect(roundHalfUp(1.49)).toBe(1);
    expect(roundHalfUp(1.51)).toBe(2);
    expect(roundHalfUp(7)).toBe(7);
    expect(roundHalfUp(-1.4)).toBe(-1);
    expect(roundHalfUp(-1.6)).toBe(-2);
  });

  it("no devuelve -0", () => {
    expect(Object.is(roundHalfUp(-0.1), 0)).toBe(true);
    expect(Object.is(roundHalfUp(0), 0)).toBe(true);
  });

  it("rechaza valores no finitos", () => {
    expect(() => roundHalfUp(Number.NaN)).toThrow(RangeError);
    expect(() => roundHalfUp(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => roundHalfUp(Number.NEGATIVE_INFINITY)).toThrow(RangeError);
  });
});

describe("toCents", () => {
  it("convierte pesos enteros y decimales a centavos enteros", () => {
    expect(toCents(0)).toBe(0);
    expect(toCents(1)).toBe(100);
    expect(toCents(270)).toBe(27000);
    expect(toCents(270.0)).toBe(27000);
    expect(toCents(19.99)).toBe(1999);
    expect(toCents(0.1 + 0.2)).toBe(30);
  });

  it("aplica half-up en .005 y evita errores binarios", () => {
    expect(toCents(0.005)).toBe(1);
    expect(toCents(0.004)).toBe(0);
    expect(toCents(1.005)).toBe(101);
    expect(toCents(10.005)).toBe(1001);
    expect(toCents(19.995)).toBe(2000);
    expect(toCents(19.999)).toBe(2000);
    expect(toCents(270.05)).toBe(27005);
    expect(toCents(123.456)).toBe(12346);
    expect(toCents(2.675)).toBe(268);
  });

  it("aplica half-up alejándose de cero en negativos", () => {
    expect(toCents(-0.005)).toBe(-1);
    expect(toCents(-10.005)).toBe(-1001);
    expect(toCents(-270)).toBe(-27000);
    expect(toCents(-0.004)).toBe(0);
  });

  it("rechaza valores no finitos", () => {
    expect(() => toCents(Number.NaN)).toThrow(RangeError);
    expect(() => toCents(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});

describe("fromCents", () => {
  it("convierte centavos enteros a pesos", () => {
    expect(fromCents(0)).toBe(0);
    expect(fromCents(1)).toBe(0.01);
    expect(fromCents(27000)).toBe(270);
    expect(fromCents(-123456)).toBe(-1234.56);
  });

  it("rechaza centavos no enteros", () => {
    expect(() => fromCents(10.5)).toThrow(RangeError);
    expect(() => fromCents(Number.NaN)).toThrow(RangeError);
  });
});

describe("assertIntegerCents", () => {
  it("acepta enteros seguros", () => {
    expect(assertIntegerCents(0)).toBe(0);
    expect(assertIntegerCents(-50)).toBe(-50);
    expect(assertIntegerCents(123456)).toBe(123456);
  });

  it("rechaza floats, NaN e Infinity", () => {
    expect(() => assertIntegerCents(0.01)).toThrow(RangeError);
    expect(() => assertIntegerCents(Number.NaN)).toThrow(RangeError);
    expect(() => assertIntegerCents(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});

describe("sumCents", () => {
  it("suma importes enteros", () => {
    expect(sumCents([])).toBe(0);
    expect(sumCents([100, 250, 50])).toBe(400);
    expect(sumCents([1000, -250])).toBe(750);
  });

  it("rechaza cualquier importe no entero", () => {
    expect(() => sumCents([100, 0.5])).toThrow(RangeError);
  });
});

describe("percentOfCents / taxCents", () => {
  it("IVA 16 % sobre $270.00 = $43.20 exacto (P-21 / F2-03)", () => {
    expect(taxCents(27000, 16)).toBe(4320);
    expect(percentOfCents(27000, 16)).toBe(4320);
    expect(totalWithTaxCents(27000, 16)).toBe(31320);
    expect(formatMoney(taxCents(27000, 16))).toBe("$43.20");
  });

  it("IVA 8 % sobre $270.00 = $21.60 exacto", () => {
    expect(taxCents(27000, 8)).toBe(2160);
    expect(totalWithTaxCents(27000, 8)).toBe(29160);
  });

  it("redondea fracciones de centavo con half-up", () => {
    expect(percentOfCents(1, 50)).toBe(1); // 0.5 centavo -> 1
    expect(percentOfCents(1, 16)).toBe(0); // 0.16 centavo -> 0
    expect(percentOfCents(335, 10)).toBe(34); // 33.5 centavos -> 34
    expect(percentOfCents(12345, 16)).toBe(1975); // 1975.2 -> 1975
    expect(percentOfCents(12345, 8)).toBe(988); // 987.6 -> 988
  });

  it("aplica half-up alejándose de cero en importes negativos", () => {
    expect(percentOfCents(-335, 10)).toBe(-34);
    expect(percentOfCents(-1, 50)).toBe(-1);
  });

  it("maneja tasa 0 % y subtotal 0", () => {
    expect(taxCents(27000, 0)).toBe(0);
    expect(taxCents(0, 16)).toBe(0);
    expect(totalWithTaxCents(0, 16)).toBe(0);
  });

  it("rechaza entradas inválidas", () => {
    expect(() => percentOfCents(10.5, 16)).toThrow(RangeError);
    expect(() => percentOfCents(100, Number.NaN)).toThrow(RangeError);
    expect(() => taxCents(0.5, 16)).toThrow(RangeError);
  });
});

describe("formatMoney", () => {
  it("formatea centavos como moneda MXN", () => {
    expect(formatMoney(0)).toBe("$0.00");
    expect(formatMoney(1)).toBe("$0.01");
    expect(formatMoney(27000)).toBe("$270.00");
    expect(formatMoney(4320)).toBe("$43.20");
    expect(formatMoney(-123456)).toBe("-$1,234.56");
    expect(formatMoney(-12345600)).toBe("-$123,456.00");
  });

  it("acepta moneda y locale opcionales", () => {
    expect(formatMoney(123450, { currency: "USD", locale: "en-US" })).toBe("$1,234.50");
  });

  it("rechaza centavos no enteros", () => {
    expect(() => formatMoney(12.34)).toThrow(RangeError);
  });
});
