import type { Campania } from "../entities/campania.entity";
import { CampaniasService } from "./campanias.service";

type Priv = {
  calcularImporteSeguro: (
    tipo: string,
    valor: number | null,
    campania: Campania,
    precioVentaQq: number | null,
  ) => number;
};

const admin = { id: "sys1", roles: ["sys-admin"], idEmpresas: [] };

function campaniaBase(overrides: Record<string, unknown> = {}): Campania {
  return {
    id: 1,
    idLote: 10,
    campania: "26/27",
    idCultivo: 1,
    precioXQq: 30000,
    qqAsegurados: 30,
    idAseguradora: null,
    seguroTipo: null,
    seguroValor: null,
    idImporteSeguro: null,
    activo: true,
    lote: { id: 10, idEmpresa: 1 },
    cultivo: { id: 1, nombre: "Soja", tipoCosecha: "gruesa" },
    ...overrides,
  } as unknown as Campania;
}

function svcConMocks(camp: Campania) {
  const svc = Object.create(CampaniasService.prototype) as CampaniasService;
  const costoRepo = {
    findOne: jest.fn(async () => ({
      id: 55,
      nombre: "Seguro",
      idEmpresa: null,
      uidPropietario: null,
    })),
  };
  const campaniaCostoRepo = {
    findOne: jest.fn(async () => null),
    create: jest.fn((v: unknown) => v),
    save: jest.fn(async (v: unknown) => ({ id: 77, ...(v as object) })),
    find: jest.fn(async () => []),
    delete: jest.fn(async () => ({ affected: 1 })),
  };
  const campaniaRepo = {
    findOne: jest.fn(async () => camp),
    save: jest.fn(async (v: unknown) => v),
  };
  Object.assign(svc as unknown as Record<string, unknown>, {
    campaniaRepo,
    campaniaCostoRepo,
    costoRepo,
    aseguradoraRepo: {
      findOne: jest.fn(async () => ({ id: 3, activo: true })),
    },
  });
  return { svc, campaniaRepo, campaniaCostoRepo, costoRepo };
}

describe("CampaniasService: cálculo del importe del seguro", () => {
  const svc = Object.create(CampaniasService.prototype) as unknown as Priv;

  it("prima % = qq x precio x %", () => {
    expect(
      svc.calcularImporteSeguro("prima", 2, campaniaBase(), 30000),
    ).toBeCloseTo(18000);
  });

  it("costo_ha = valor directo (sin precio)", () => {
    expect(
      svc.calcularImporteSeguro("costo_ha", 12345, campaniaBase(), null),
    ).toBe(12345);
  });

  it("kg_ha = (kg/100) x precio", () => {
    expect(
      svc.calcularImporteSeguro("kg_ha", 100, campaniaBase(), 30000),
    ).toBeCloseTo(30000);
    expect(
      svc.calcularImporteSeguro("kg_ha", 50, campaniaBase(), 30000),
    ).toBeCloseTo(15000);
  });

  it("sin precio de venta, prima y kg dan 0", () => {
    expect(svc.calcularImporteSeguro("prima", 5, campaniaBase(), null)).toBe(0);
    expect(svc.calcularImporteSeguro("kg_ha", 100, campaniaBase(), 0)).toBe(0);
  });

  it("valor nulo o 0 da 0", () => {
    expect(
      svc.calcularImporteSeguro("costo_ha", null, campaniaBase(), 30000),
    ).toBe(0);
    expect(svc.calcularImporteSeguro("prima", 0, campaniaBase(), 30000)).toBe(
      0,
    );
  });
});

describe("CampaniasService.guardarSeguro / limpiarSeguro", () => {
  it("guardar crea la fila 'Seguro' global con unidadesHa=1 e importe calculado", async () => {
    const camp = campaniaBase();
    const { svc, campaniaCostoRepo, campaniaRepo } = svcConMocks(camp);
    const out = await svc.guardarSeguro(
      1,
      { tipo: "prima", valor: 2, idAseguradora: 3, qqAsegurados: 30 },
      admin,
    );
    expect(campaniaCostoRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        idCampania: 1,
        idCosto: 55,
        unidadesHa: 1,
        costoUnidad: 18000,
      }),
    );
    expect(camp.seguroTipo).toBe("prima");
    expect(Number(camp.seguroValor)).toBe(2);
    expect(camp.idImporteSeguro).toBe(77);
    expect(out.campania).toBe(camp);
    expect(campaniaRepo.save).toHaveBeenCalled();
  });

  it("guardar con fila existente actualiza en vez de duplicar", async () => {
    const camp = campaniaBase({ idImporteSeguro: 77 });
    const { svc, campaniaCostoRepo } = svcConMocks(camp);
    campaniaCostoRepo.findOne.mockResolvedValue({
      id: 77,
      idCampania: 1,
      idCosto: 55,
      unidadesHa: 9,
      costoUnidad: 1,
    });
    await svc.guardarSeguro(1, { tipo: "costo_ha", valor: 5000 }, admin);
    expect(campaniaCostoRepo.create).not.toHaveBeenCalled();
    expect(campaniaCostoRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ id: 77, unidadesHa: 1, costoUnidad: 5000 }),
    );
  });

  it("limpiar borra la fila generada y null-ea tipo/valor/importe", async () => {
    const camp = campaniaBase({
      idImporteSeguro: 77,
      seguroTipo: "prima",
      seguroValor: 2,
    });
    const { svc, campaniaCostoRepo } = svcConMocks(camp);
    await svc.limpiarSeguro(1, admin);
    expect(campaniaCostoRepo.delete).toHaveBeenCalledWith(77);
    expect(camp.seguroTipo).toBeNull();
    expect(camp.seguroValor).toBeNull();
    expect(camp.idImporteSeguro).toBeNull();
  });
});
