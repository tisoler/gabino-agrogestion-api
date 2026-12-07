// Helpers de cálculo para la vista Campaña.
// Réplica del archivo `gabino-agrogestion-ui/src/lib/campanias.ts` para que
// el backend pueda devolver totales ya computados en el dashboard.

export interface CampaniaLaborCalc {
  idLabor: number;
  superficieLaboreada: number | string | null;
  costoLaborHa: number | string | null;
}

export interface CampaniaInsumoCalc {
  idInsumo: number;
  unidadesHa: number | string | null;
  costoUnidad: number | string | null;
  superficieAplicada?: number | string | null;
}

export interface CampaniaCostoCalc {
  idCosto: number;
  unidadesHa: number | string | null;
  costoUnidad: number | string | null;
}

export interface CampaniaParaCalculo {
  supSembrada: number;
  supCosechada: number;
  prodNetaTotalQq: number;
  precioXQq: number;
  comercializacionPct: number;
  cosechaXHa: number;
  alquilerQqHa: number;
  /**
   * Precio del quintal para el alquiler ($/qq). NULL/undefined = fallback a
   * `precioXQq` (datos anteriores a la migración 040).
   */
  alquilerPrecioXQq?: number | string | null;
  labores: CampaniaLaborCalc[];
  insumos: CampaniaInsumoCalc[];
  costos: CampaniaCostoCalc[];
}

export interface ResultadosCampania {
  rendimientoQqHa: number;
  ingresoNetoHa: number;
  ingresoNetoLote: number;

  costoCosechaHa: number;
  costoCosechaLote: number;

  costoTotalLaboresHa: number;
  costoTotalLaboresLote: number;

  costoTotalInsumosHa: number;
  costoTotalInsumosLote: number;

  costoTotalCostosHa: number;
  costoTotalCostosLote: number;

  totalCostosDirectosHa: number;
  totalCostosDirectosLote: number;

  costoAlquilerHa: number;
  costoAlquilerLote: number;

  margenBrutoSAlquilerHa: number;
  margenBrutoSAlquilerLote: number;

  margenBrutoCAlquilerHa: number;
  margenBrutoCAlquilerLote: number;
}

const num = (v: number | string | null | undefined): number => {
  if (v === null || v === undefined) return 0;
  const n = typeof v === "string" ? parseFloat(v) : v;
  return Number.isFinite(n) ? n : 0;
};

export type EstadoProduccion =
  "pre-siembra" | "vegetativo" | "floracion" | "cosechado";

/**
 * Umbral provisorio (hasta tener modelos por cultivo): a los 60 días de la
 * siembra se considera pasada a floración.
 */
export const DIAS_A_FLORACION = 60;

/**
 * Estado fenológico grueso de una producción (regla provisoria, fuente única
 * usada por el listado, el detalle y los filtros):
 *  - cosechado: tiene sup. cosechada cargada (> 0).
 *  - pre-siembra: sin fecha de siembra (ni manual ni por labor).
 *  - vegetativo / floracion: según días desde la siembra (ver DIAS_A_FLORACION).
 */
export function estadoProduccion(
  fechaSiembra: string | null | undefined,
  supCosechada: number | string | null | undefined,
  ahora: Date = new Date(),
): EstadoProduccion {
  if (num(supCosechada) > 0) return "cosechado";
  if (!fechaSiembra) return "pre-siembra";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(fechaSiembra));
  if (!m) return "pre-siembra";
  const siembra = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const hoy = new Date(ahora.getFullYear(), ahora.getMonth(), ahora.getDate());
  const dias = Math.floor((hoy.getTime() - siembra.getTime()) / 86400000);
  return dias > DIAS_A_FLORACION ? "floracion" : "vegetativo";
}

export function calcularResultados(
  c: CampaniaParaCalculo,
  dolarInsumo = 1,
): ResultadosCampania {
  const supSembrada = num(c.supSembrada);
  const supCosechada = num(c.supCosechada);
  const prodNeta = num(c.prodNetaTotalQq);
  const precio = num(c.precioXQq);
  const comercPct = num(c.comercializacionPct);
  const cosechaHa = num(c.cosechaXHa);
  const alquilerQqHa = num(c.alquilerQqHa);
  const precioAlquiler =
    c.alquilerPrecioXQq === null || c.alquilerPrecioXQq === undefined
      ? precio
      : num(c.alquilerPrecioXQq);
  const dInsumo = num(dolarInsumo) || 1;

  const rendimientoQqHa = supCosechada > 0 ? prodNeta / supCosechada : 0;
  const ingresoNetoHa = rendimientoQqHa * precio * (1 - comercPct / 100);

  const costoTotalLaboresHa = (c.labores || []).reduce((acc, l) => {
    if (supSembrada <= 0) return acc;
    return (
      acc + (num(l.costoLaborHa) * num(l.superficieLaboreada)) / supSembrada
    );
  }, 0);

  // El costo/unidad de insumos se guarda en USD: se convierte a pesos con el
  // dólar venta (dolarInsumo) para que todos los indicadores queden en pesos.
  const costoTotalInsumosHa =
    (c.insumos || []).reduce((acc, i) => {
      if (supSembrada <= 0) return acc;
      return (
        acc +
        (num(i.unidadesHa) * num(i.costoUnidad) * num(i.superficieAplicada)) /
          supSembrada
      );
    }, 0) * dInsumo;
  const costoTotalCostosHa = (c.costos || []).reduce(
    (acc, k) => acc + num(k.unidadesHa) * num(k.costoUnidad),
    0,
  );

  const totalCostosDirectosHa =
    cosechaHa + costoTotalLaboresHa + costoTotalInsumosHa + costoTotalCostosHa;
  const margenBrutoSAlquilerHa = ingresoNetoHa - totalCostosDirectosHa;
  const costoAlquilerHa = alquilerQqHa * precioAlquiler;
  const margenBrutoCAlquilerHa = margenBrutoSAlquilerHa - costoAlquilerHa;

  return {
    rendimientoQqHa,
    ingresoNetoHa,
    ingresoNetoLote: ingresoNetoHa * supSembrada,

    costoCosechaHa: cosechaHa,
    costoCosechaLote: cosechaHa * supSembrada,

    costoTotalLaboresHa,
    costoTotalLaboresLote: costoTotalLaboresHa * supSembrada,

    costoTotalInsumosHa,
    costoTotalInsumosLote: costoTotalInsumosHa * supSembrada,

    costoTotalCostosHa,
    costoTotalCostosLote: costoTotalCostosHa * supSembrada,

    totalCostosDirectosHa,
    totalCostosDirectosLote: totalCostosDirectosHa * supSembrada,

    costoAlquilerHa,
    costoAlquilerLote: costoAlquilerHa * supSembrada,

    margenBrutoSAlquilerHa,
    margenBrutoSAlquilerLote: margenBrutoSAlquilerHa * supSembrada,

    margenBrutoCAlquilerHa,
    margenBrutoCAlquilerLote: margenBrutoCAlquilerHa * supSembrada,
  };
}
