import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { Roles } from "src/constantes";
import { CultivosService } from "./cultivos.service";
import type { FirestoreCacheService } from "../cache/firestore-cache.service";

const sys = { id: "sys1", roles: [Roles.SYS_ADMIN], idEmpresas: [] };
const asesor1 = { id: "asesor1", roles: [Roles.ASESOR], idEmpresas: [1, 2] };
const asesor2 = { id: "asesor2", roles: [Roles.ASESOR], idEmpresas: [3] };
const asesorAdmin = {
  id: "aa1",
  roles: [Roles.ASESOR_ADMIN],
  idEmpresas: [1],
};
const productor = { id: "prod1", roles: [Roles.PRODUCTOR], idEmpresas: [1] };

const cropGlobal = {
  id: 10,
  nombre: "Soja",
  uidPropietario: null,
  idEmpresa: null,
  activo: true,
};
const cropAsesor1 = {
  id: 11,
  nombre: "Trigo",
  uidPropietario: "asesor1",
  idEmpresa: null,
  activo: true,
};
const cropAsesor2 = {
  id: 12,
  nombre: "Maíz",
  uidPropietario: "asesor2",
  idEmpresa: null,
  activo: true,
};
const cropEmpresa1 = {
  id: 13,
  nombre: "Girasol",
  uidPropietario: null,
  idEmpresa: 1,
  activo: true,
};
const cropEmpresa9 = {
  id: 14,
  nombre: "Sorgo",
  uidPropietario: null,
  idEmpresa: 9,
  activo: true,
};

interface VarRow {
  id: number;
  idCultivo: number;
  nombre: string;
  uidPropietario: string | null;
  idEmpresa: number | null;
  activo: boolean;
}

/** Fake QB mínimo: interpreta las condiciones de assertVariedadNombreUnico. */
class FakeQb {
  private calls: { cond: string; params: Record<string, unknown> }[] = [];
  constructor(private rows: VarRow[]) {}
  where(cond: string, params?: Record<string, unknown>) {
    this.calls.push({ cond, params: params ?? {} });
    return this;
  }
  andWhere(cond: string, params?: Record<string, unknown>) {
    this.calls.push({ cond, params: params ?? {} });
    return this;
  }
  async getOne() {
    const p = Object.assign({}, ...this.calls.map((c) => c.params));
    const found = this.rows.filter((r) => {
      if (!r.activo) return false;
      if (r.idCultivo !== p.idCultivo) return false;
      if (r.nombre.toLowerCase() !== p.lower) return false;
      if (p.excludeId !== undefined && r.id === p.excludeId) return false;
      const esGlobal = r.uidPropietario == null && r.idEmpresa == null;
      if (p.uidVar !== undefined)
        return esGlobal || r.uidPropietario === p.uidVar;
      if (p.empVar !== undefined)
        return (
          esGlobal || (r.uidPropietario == null && r.idEmpresa === p.empVar)
        );
      return esGlobal;
    });
    return found[0] ?? null;
  }
}

function setup(seedRows: VarRow[] = []) {
  const crops = [
    cropGlobal,
    cropAsesor1,
    cropAsesor2,
    cropEmpresa1,
    cropEmpresa9,
  ];
  const rows: VarRow[] = seedRows.map((r) => ({ ...r }));
  let nextId = 100;
  const cultivoRepo = {
    findOne: jest.fn(
      async ({ where }: any) => crops.find((c) => c.id === where.id) ?? null,
    ),
  };
  const variedadRepo = {
    findOne: jest.fn(
      async ({ where }: any) => rows.find((r) => r.id === where.id) ?? null,
    ),
    create: jest.fn((obj: any) => ({ ...obj })),
    save: jest.fn(async (v: any) => {
      const row: VarRow = { activo: true, ...v, id: v.id ?? ++nextId };
      const idx = rows.findIndex((r) => r.id === row.id);
      if (idx >= 0) rows[idx] = row;
      else rows.push(row);
      return row;
    }),
    createQueryBuilder: jest.fn(() => new FakeQb(rows)),
  };
  const cache = {
    getOrLoadUsuarios: jest.fn(async () => []),
    getOrLoadAuth: jest.fn(async () => null),
  } as unknown as FirestoreCacheService;
  const svc = new CultivosService(
    cultivoRepo as never,
    variedadRepo as never,
    cache,
  );
  return { svc, rows };
}

describe("createVariedad", () => {
  it("asesor en cultivo global: variedad del asesor (todos sus productores)", async () => {
    const { svc } = setup();
    const v = await svc.createVariedad(
      { idCultivo: 10, nombre: "DM 40" },
      asesor1,
      2,
    );
    expect(v).toMatchObject({
      idCultivo: 10,
      nombre: "Dm 40",
      uidPropietario: "asesor1",
      idEmpresa: null,
    });
  });

  it("dos asesores pueden tener la misma variedad en un cultivo global", async () => {
    const { svc } = setup();
    await svc.createVariedad({ idCultivo: 10, nombre: "DM 40" }, asesor1);
    const v2 = await svc.createVariedad(
      { idCultivo: 10, nombre: "dm 40" },
      asesor2,
    );
    expect(v2.uidPropietario).toBe("asesor2");
  });

  it("el mismo asesor no puede repetir la variedad en el mismo cultivo global", async () => {
    const { svc } = setup();
    await svc.createVariedad({ idCultivo: 10, nombre: "DM 40" }, asesor1);
    await expect(
      svc.createVariedad({ idCultivo: 10, nombre: "Dm 40" }, asesor1),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("asesor no puede repetir el nombre de una variedad global del cultivo", async () => {
    const { svc } = setup([
      {
        id: 1,
        idCultivo: 10,
        nombre: "Global 1",
        uidPropietario: null,
        idEmpresa: null,
        activo: true,
      },
    ]);
    await expect(
      svc.createVariedad({ idCultivo: 10, nombre: "global 1" }, asesor1),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("asesor-admin en cultivo global: variedad global (como sys-admin)", async () => {
    const { svc } = setup();
    const v = await svc.createVariedad(
      { idCultivo: 10, nombre: "Nueva" },
      asesorAdmin,
      1,
    );
    expect(v).toMatchObject({ uidPropietario: null, idEmpresa: null });
  });

  it("sys-admin en cultivo global: variedad global", async () => {
    const { svc } = setup();
    const v = await svc.createVariedad({ idCultivo: 10, nombre: "Nueva" }, sys);
    expect(v).toMatchObject({ uidPropietario: null, idEmpresa: null });
  });

  it("asesor en su cultivo de asesor: hereda su uid (sin empresa)", async () => {
    const { svc } = setup();
    const v = await svc.createVariedad(
      { idCultivo: 11, nombre: "B2320" },
      asesor1,
      2,
    );
    expect(v).toMatchObject({ uidPropietario: "asesor1", idEmpresa: null });
  });

  it("asesor en cultivo de otro asesor: prohibido; asesor-admin: permitido (hereda al dueño)", async () => {
    const { svc } = setup();
    await expect(
      svc.createVariedad({ idCultivo: 12, nombre: "X" }, asesor1),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const v = await svc.createVariedad(
      { idCultivo: 12, nombre: "X" },
      asesorAdmin,
    );
    expect(v).toMatchObject({ uidPropietario: "asesor2", idEmpresa: null });
  });

  it("asesor en cultivo de empresa propia sí; en otra empresa no", async () => {
    const { svc } = setup();
    const v = await svc.createVariedad({ idCultivo: 13, nombre: "X" }, asesor1);
    expect(v).toMatchObject({ uidPropietario: null, idEmpresa: 1 });
    await expect(
      svc.createVariedad({ idCultivo: 14, nombre: "X" }, asesor1),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("productor en cultivo global: queda de su empresa actual", async () => {
    const { svc } = setup();
    const v = await svc.createVariedad(
      { idCultivo: 10, nombre: "X" },
      productor,
      1,
    );
    expect(v).toMatchObject({ uidPropietario: null, idEmpresa: 1 });
  });
});

describe("updateVariedad", () => {
  const base: VarRow[] = [
    {
      id: 1,
      idCultivo: 10,
      nombre: "Global 1",
      uidPropietario: null,
      idEmpresa: null,
      activo: true,
    },
    {
      id: 2,
      idCultivo: 10,
      nombre: "De asesor1",
      uidPropietario: "asesor1",
      idEmpresa: null,
      activo: true,
    },
  ];

  it("asesor-admin edita una variedad global (como sys-admin)", async () => {
    const { svc } = setup(base);
    const v = await svc.updateVariedad(1, { nombre: "Global 2" }, asesorAdmin);
    expect(v.nombre).toBe("Global 2");
  });

  it("asesor no edita la variedad global ni la de otro asesor; sí la propia", async () => {
    const { svc } = setup(base);
    await expect(
      svc.updateVariedad(1, { nombre: "Z" }, asesor1),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      svc.updateVariedad(2, { nombre: "Z" }, asesor2),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const v = await svc.updateVariedad(2, { nombre: "Renombrada" }, asesor1);
    expect(v.nombre).toBe("Renombrada");
  });

  it("asesor-admin edita la variedad de otro asesor", async () => {
    const { svc } = setup(base);
    const v = await svc.updateVariedad(2, { nombre: "Editada" }, asesorAdmin);
    expect(v.nombre).toBe("Editada");
  });

  it("renombrar a un nombre global existente en el mismo cultivo choca", async () => {
    const { svc } = setup(base);
    await expect(
      svc.updateVariedad(2, { nombre: "Global 1" }, asesor1),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
