import {
  calcularResultados,
  estadoProduccion,
  type CampaniaParaCalculo,
} from "./campanias.calculos";

function base(
  overrides: Partial<CampaniaParaCalculo> = {},
): CampaniaParaCalculo {
  return {
    supSembrada: 100,
    supCosechada: 80,
    prodNetaTotalQq: 4000,
    precioXQq: 300,
    comercializacionPct: 10,
    cosechaXHa: 100,
    alquilerQqHa: 10,
    labores: [{ idLabor: 1, superficieLaboreada: 50, costoLaborHa: 200 }],
    insumos: [
      { idInsumo: 1, unidadesHa: 2, costoUnidad: 10, superficieAplicada: 50 },
    ],
    costos: [{ idCosto: 1, unidadesHa: 3, costoUnidad: 10 }],
    ...overrides,
  };
}

describe("calcularResultados", () => {
  it("calcula rinde, ingreso, ponderados y márgenes (insumos en USD x dólar)", () => {
    const r = calcularResultados(base(), 1000);
    expect(r.rendimientoQqHa).toBeCloseTo(50);
    expect(r.ingresoNetoHa).toBeCloseTo(13500);
    expect(r.costoTotalLaboresHa).toBeCloseTo(100);
    expect(r.costoTotalInsumosHa).toBeCloseTo(10000);
    expect(r.costoTotalCostosHa).toBeCloseTo(30);
    expect(r.totalCostosDirectosHa).toBeCloseTo(10230);
    expect(r.margenBrutoSAlquilerHa).toBeCloseTo(3270);
    // Alquiler sin precio propio: fallback al precio de venta (300).
    expect(r.costoAlquilerHa).toBeCloseTo(3000);
    expect(r.margenBrutoCAlquilerHa).toBeCloseTo(270);
    expect(r.ingresoNetoLote).toBeCloseTo(13500 * 100);
  });

  it("usa el precio propio del alquiler cuando está guardado", () => {
    const r = calcularResultados(base({ alquilerPrecioXQq: 250 }), 1000);
    expect(r.costoAlquilerHa).toBeCloseTo(2500);
    expect(r.margenBrutoCAlquilerHa).toBeCloseTo(770);
  });

  it("sin sup. sembrada los ponderados dan 0 (no NaN)", () => {
    const r = calcularResultados(base({ supSembrada: 0 }), 1000);
    expect(r.costoTotalLaboresHa).toBe(0);
    expect(r.costoTotalInsumosHa).toBe(0);
    expect(r.costoTotalCostosHa).toBeCloseTo(30);
    expect(Number.isFinite(r.margenBrutoSAlquilerHa)).toBe(true);
  });

  it("sin sup. cosechada el rinde es 0", () => {
    const r = calcularResultados(base({ supCosechada: 0 }), 1000);
    expect(r.rendimientoQqHa).toBe(0);
    expect(r.ingresoNetoHa).toBe(0);
  });

  it("acepta valores como string (decimales de TypeORM) y dólar 0 como 1", () => {
    const r = base() as unknown as CampaniaParaCalculo;
    (r as unknown as Record<string, unknown>).supSembrada = "100";
    (r as unknown as Record<string, unknown>).alquilerPrecioXQq = "250";
    const out = calcularResultados(r, 0);
    expect(out.costoAlquilerHa).toBeCloseTo(2500);
    expect(out.costoTotalInsumosHa).toBeCloseTo(10);
  });
});

describe("estadoProduccion", () => {
  const hoy = new Date(2026, 10, 26, 15, 30);
  const haceDias = (d: number): string => {
    const f = new Date(hoy);
    f.setDate(f.getDate() - d);
    const iso = (n: number) => String(n).padStart(2, "0");
    return `${f.getFullYear()}-${iso(f.getMonth() + 1)}-${iso(f.getDate())}`;
  };

  it("cosechado si hay sup. cosechada (prioridad sobre fechas)", () => {
    expect(estadoProduccion(haceDias(100), 13, hoy)).toBe("cosechado");
    expect(estadoProduccion(null, "0.5", hoy)).toBe("cosechado");
  });

  it("pre-siembra sin fecha o con fecha inválida", () => {
    expect(estadoProduccion(null, 0, hoy)).toBe("pre-siembra");
    expect(estadoProduccion("", 0, hoy)).toBe("pre-siembra");
    expect(estadoProduccion("no-es-fecha", 0, hoy)).toBe("pre-siembra");
  });

  it("vegetativo hasta el día 60 inclusive y floración desde el 61", () => {
    expect(estadoProduccion(haceDias(0), 0, hoy)).toBe("vegetativo");
    expect(estadoProduccion(haceDias(60), 0, hoy)).toBe("vegetativo");
    expect(estadoProduccion(haceDias(61), 0, hoy)).toBe("floracion");
  });

  it("fecha futura cuenta como vegetativo (días negativos <= 60)", () => {
    expect(estadoProduccion(haceDias(-5), 0, hoy)).toBe("vegetativo");
  });
});
