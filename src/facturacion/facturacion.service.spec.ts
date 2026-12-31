import { BadRequestException } from "@nestjs/common";
import {
  calcularMontosPlan,
  FacturacionService,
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
  it("Hora (3 prod. en ago): semestre jul–dic prorrateado, 6 meses a dic", () => {
    const prods = [
      prod(1, 1, "2026-08-10"),
      prod(2, 1, "2026-08-14"),
      prod(3, 1, "2026-08-21"),
    ];
    const m = calcularMontosPlan(prods, SEGMENTOS_PLAN_DEFAULT, HOY);
    // Semestre jul–dic: cuota $30k/mes ÷ 3 = $10k por producción y mes; 6 meses.
    for (const id of [1, 2, 3]) {
      expect(m.get(id)?.meses).toBe(6);
      expect(m.get(id)?.monto).toBeCloseTo(60000, 2);
    }
    const total = [...m.values()].reduce((a, x) => a + x.monto, 0);
    expect(total).toBeCloseTo(180000, 2);
  });

  it("creada el último mes del semestre devenga el semestre completo", () => {
    const prods = [
      prod(1, 1, "2026-12-20"), // semestre jul–dic 2026
      prod(2, 2, "2026-06-15"), // semestre ene–jun 2026 (ya cerrado)
    ];
    const m = calcularMontosPlan(prods, SEGMENTOS_PLAN_DEFAULT, HOY);
    // Cada una sola en su empresa/semestre: cuota plena × 6 meses.
    expect(m.get(1)?.meses).toBe(6);
    expect(m.get(1)?.monto).toBeCloseTo(180000, 2);
    expect(m.get(2)?.meses).toBe(6);
    expect(m.get(2)?.monto).toBeCloseTo(180000, 2);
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
    // Mismo semestre (jul–dic): 4 producciones → cuota $35k prorrateada.
    // A oct: 4 meses (jul–oct) × $35k ÷ 4 = $35k para todas, sin importar
    // el mes de carga dentro del semestre.
    expect(m.get(1)?.monto).toBeCloseTo(35000, 2);
    expect(m.get(1)?.meses).toBe(4);
    expect(m.get(4)?.monto).toBeCloseTo(35000, 2);
    expect(m.get(4)?.meses).toBe(4);
    expect(m.get(4)?.precioSegmento).toBe(35000);
  });

  it("la pagada devenga hasta su pago dentro del semestre; la otra sigue hasta fin de semestre", () => {
    const prods = [
      prod(1, 1, "2026-08-15", {
        estado: "pagado",
        fechaPago: new Date("2026-08-20T12:00:00"),
      }),
      prod(2, 1, "2026-10-05"),
    ];
    const m = calcularMontosPlan(prods, SEGMENTOS_PLAN_DEFAULT, HOY);
    // Semestre jul–dic con 2 producciones: cuota $30k ($15k c/u por mes).
    // Prod 1 pagó en agosto: jul–ago = 2 meses → $30k. Prod 2 sigue devengando
    // todo el semestre: 6 meses → $90k.
    expect(m.get(1)?.monto).toBeCloseTo(30000, 2);
    expect(m.get(1)?.meses).toBe(2);
    expect(m.get(2)?.monto).toBeCloseTo(90000, 2);
    expect(m.get(2)?.meses).toBe(6);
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
    expect(m.get(1)?.monto).toBeCloseTo(30000 * 6, 2); // sola: cuota plena × 6 meses
    expect(m.get(2)?.monto).toBeCloseTo((35000 / 4) * 6, 2); // entre 4: tramo 35k
  });
});

describe("FacturacionService.getBalance (resumen)", () => {
  it("el resumen suma lo de empresas/dueños (pendiente en vivo + snapshot pagado)", async () => {
    const ahora = new Date();
    const lote = {
      idEmpresa: 25,
      idUsuario: "prod1",
      nombreUsuario: "Productor Uno",
      emailUsuario: "prod@mock.local",
      descripcion: "Lote A",
      empresa: { nombre: "Productor Qa" },
    };
    const filas = [
      {
        id: 1,
        campania: "2026/27",
        createdAt: ahora,
        fechaSiembra: null,
        idLote: 10,
        idCultivo: 1,
        lote,
        cultivo: { nombre: "Soja" },
      },
      {
        id: 2,
        campania: "2026/27",
        createdAt: new Date("2026-08-10T12:00:00"),
        fechaSiembra: "2026-08-05",
        idLote: 11,
        idCultivo: 1,
        lote: { ...lote, descripcion: "Lote B" },
        cultivo: { nombre: "Soja" },
      },
    ];
    const qb: any = {
      leftJoinAndSelect: jest.fn(() => qb),
      where: jest.fn(() => qb),
      andWhere: jest.fn(() => qb),
      orderBy: jest.fn(() => qb),
      addOrderBy: jest.fn(() => qb),
      getMany: jest.fn(async () => filas),
    };
    const campaniaRepo: any = {
      createQueryBuilder: jest.fn(() => qb),
      query: jest.fn(async (sql: string) =>
        sql.includes("produccion_pago")
          ? [
              {
                id_campania: 2,
                estado: "pagado",
                monto: "12345.00",
                meses: 6,
                fecha_pago: ahora,
              },
            ]
          : [{ campania: "2026/27" }],
      ),
    };
    const configRepo: any = { findOne: jest.fn(async () => null) };
    const svc = new FacturacionService(campaniaRepo, {} as never, configRepo);

    const balance = await svc.getBalance();

    // Ambas del semestre jul–dic: cuota $30k ÷ 2 por mes × 6 meses = $90.000
    // para la pendiente (creada este mes, devenga el semestre completo).
    // Pagada: snapshot $12.345.
    expect(balance.resumen).toEqual({
      aCobrar: 90000,
      cobrado: 12345,
      total: 102345,
      pendientes: 1,
      pagados: 1,
    });
    expect(balance.empresas[0].aCobrar).toBe(90000);
    expect(balance.empresas[0].cobrado).toBe(12345);
    expect(balance.periodosDisponibles).toEqual(["2026/27"]);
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
