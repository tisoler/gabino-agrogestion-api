import { BadRequestException } from "@nestjs/common";
import {
  calcularMontosPlan,
  precioSegunActivas,
  SEGMENTOS_PLAN_DEFAULT,
  validarSegmentos,
  type ProduccionPlanInput,
} from "./facturacion.service";

const HOY = new Date(2026, 11, 23); // 23-dic-2026

const prod = (
  idCampania: number,
  idEmpresa: number,
  creada: string,
  extra: Partial<ProduccionPlanInput> = {},
): ProduccionPlanInput => ({
  idCampania,
  idEmpresa,
  creadoEn: new Date(`${creada}T12:00:00`),
  estado: "pendiente",
  fechaPago: null,
  ...extra,
});

describe("precioSegunActivas", () => {
  it("aplica el segmento según la cantidad de activas", () => {
    expect(precioSegunActivas(0, SEGMENTOS_PLAN_DEFAULT)).toBe(0);
    expect(precioSegunActivas(1, SEGMENTOS_PLAN_DEFAULT)).toBe(30000);
    expect(precioSegunActivas(3, SEGMENTOS_PLAN_DEFAULT)).toBe(30000);
    expect(precioSegunActivas(4, SEGMENTOS_PLAN_DEFAULT)).toBe(35000);
    expect(precioSegunActivas(12, SEGMENTOS_PLAN_DEFAULT)).toBe(45000);
    expect(precioSegunActivas(36, SEGMENTOS_PLAN_DEFAULT)).toBe(50000);
  });
});

describe("calcularMontosPlan", () => {
  it("Hora (3 prod. en ago): cuota de productor prorrateada, 5 meses a dic", () => {
    const prods = [
      prod(1, 1, "2026-08-10"),
      prod(2, 1, "2026-08-14"),
      prod(3, 1, "2026-08-21"),
    ];
    const m = calcularMontosPlan(prods, SEGMENTOS_PLAN_DEFAULT, HOY);
    // Cuota $30k/mes ÷ 3 activas = $10k por producción y mes; ago–dic = 5 meses.
    for (const id of [1, 2, 3]) {
      expect(m.get(id)?.meses).toBe(5);
      expect(m.get(id)?.monto).toBeCloseTo(50000, 2);
    }
    const total = [...m.values()].reduce((a, x) => a + x.monto, 0);
    expect(total).toBeCloseTo(150000, 2);
  });

  it("productor grande: el tramo salta cuando crecen las activas", () => {
    const prods = [
      prod(1, 1, "2026-08-05"),
      prod(2, 1, "2026-08-20"),
      prod(3, 1, "2026-08-25"),
      prod(4, 1, "2026-10-10"),
    ];
    const oct = new Date(2026, 9, 31);
    const m = calcularMontosPlan(prods, SEGMENTOS_PLAN_DEFAULT, oct);
    // ago–sep: 3 activas → $30k/mes ($10k c/u). oct: 4 activas → $35k ($8.750 c/u).
    expect(m.get(1)?.monto).toBeCloseTo(10000 + 10000 + 8750, 2);
    expect(m.get(1)?.meses).toBe(3);
    expect(m.get(4)?.monto).toBeCloseTo(8750, 2);
    expect(m.get(4)?.meses).toBe(1);
    expect(m.get(4)?.precioSegmento).toBe(35000);
  });

  it("mes sin activas no devenga; la pagada deja de devengar tras su pago", () => {
    const prods = [
      prod(1, 1, "2026-08-15", {
        estado: "pagado",
        fechaPago: new Date("2026-08-20T12:00:00"),
      }),
      prod(2, 1, "2026-10-05"),
    ];
    const m = calcularMontosPlan(prods, SEGMENTOS_PLAN_DEFAULT, HOY);
    // Prod 1: sólo agosto ($30k). Setiembre: 0 activas → $0. Prod 2: oct–dic $30k/mes.
    expect(m.get(1)?.monto).toBeCloseTo(30000, 2);
    expect(m.get(1)?.meses).toBe(1);
    expect(m.get(2)?.monto).toBeCloseTo(90000, 2);
    expect(m.get(2)?.meses).toBe(3);
  });

  it("pagada con snapshot: manda el congelado aunque cambien los segmentos", () => {
    const prods = [
      prod(1, 1, "2026-08-10", {
        estado: "pagado",
        fechaPago: new Date("2027-01-15T12:00:00"),
        montoSnapshot: 123456,
        mesesSnapshot: 6,
      }),
    ];
    const segmentosCambiados = [{ hasta: null, precio: 99999 }];
    const m = calcularMontosPlan(prods, segmentosCambiados, HOY);
    expect(m.get(1)?.monto).toBe(123456);
    expect(m.get(1)?.meses).toBe(6);
  });

  it("empresas distintas no se mezclan", () => {
    const prods = [
      prod(1, 1, "2026-08-10"),
      prod(2, 2, "2026-08-10"),
      prod(3, 2, "2026-08-10"),
      prod(4, 2, "2026-08-10"),
      prod(5, 2, "2026-08-10"),
    ];
    const m = calcularMontosPlan(prods, SEGMENTOS_PLAN_DEFAULT, HOY);
    expect(m.get(1)?.monto).toBeCloseTo(30000 * 5, 2); // sola: cuota plena × 5 meses
    expect(m.get(2)?.monto).toBeCloseTo((35000 / 4) * 5, 2); // entre 4: tramo 35k
  });
});

describe("validarSegmentos", () => {
  it("acepta la escala default y tramos agregados", () => {
    expect(validarSegmentos(SEGMENTOS_PLAN_DEFAULT)).toEqual(
      SEGMENTOS_PLAN_DEFAULT,
    );
    const extendida = [
      ...SEGMENTOS_PLAN_DEFAULT.slice(0, 4),
      { hasta: 18, precio: 50000 },
      { hasta: null, precio: 60000 },
    ];
    expect(validarSegmentos(extendida)).toEqual(extendida);
  });

  it("rechaza inválidos (null sin estricto, BadRequest con estricto)", () => {
    const invalidos: unknown[] = [
      [],
      [
        { hasta: 3, precio: 0 },
        { hasta: null, precio: 10 },
      ],
      [
        { hasta: 6, precio: 10 },
        { hasta: 3, precio: 10 },
        { hasta: null, precio: 10 },
      ],
      [
        { hasta: null, precio: 10 },
        { hasta: 9, precio: 10 },
      ],
      [{ hasta: 3, precio: 10 }], // último no abierto
      "no-es-arreglo",
    ];
    for (const c of invalidos) {
      expect(validarSegmentos(c)).toBeNull();
      expect(() => validarSegmentos(c, true)).toThrow(BadRequestException);
    }
  });
});
