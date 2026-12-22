import { BadRequestException } from "@nestjs/common";
import { Roles } from "src/constantes";
import { LimpiezaService } from "./limpieza.service";

const asesor1 = { id: "asesor1", roles: [Roles.ASESOR], idEmpresas: [25] };
const asesor2 = { id: "asesor2", roles: [Roles.ASESOR], idEmpresas: [25] };
const sys = { id: "sys1", roles: [Roles.SYS_ADMIN], idEmpresas: [] };
const productor = { id: "prod1", roles: [Roles.PRODUCTOR], idEmpresas: [25] };

interface Row {
  id: number;
  nombre: string;
  idEmpresa?: number | null;
  uidPropietario?: string | null;
  idCultivo?: number;
  activo?: boolean;
}

/** Repo fake: QB interpreta starts_with(LOWER(nombre)) e IN de cultivos. */
class FakeRepo {
  deleted: number[] = [];
  constructor(
    public rows: Row[],
    private referenciados: Set<number> = new Set(),
  ) {}
  createQueryBuilder() {
    const calls: { cond: string; params: Record<string, unknown> }[] = [];
    const rows = this.rows;
    const qb: any = {
      where(cond: string, params?: Record<string, unknown>) {
        calls.push({ cond, params: params ?? {} });
        return qb;
      },
      async getMany() {
        let out = [...rows];
        for (const c of calls) {
          if (c.cond.includes("starts_with")) {
            const prefijo = String(c.params.prefijo);
            out = out.filter((r) => r.nombre.toLowerCase().startsWith(prefijo));
          } else if (c.cond.includes("id_cultivo IN")) {
            const ids = c.params.ids as number[];
            out = out.filter(
              (r) => r.idCultivo != null && ids.includes(r.idCultivo),
            );
          }
        }
        return out;
      },
    };
    return qb;
  }
  async delete(id: number) {
    if (this.referenciados.has(id)) {
      const e = new Error("violates foreign key") as Error & { code?: string };
      e.code = "23503";
      throw e;
    }
    this.deleted.push(id);
    this.rows = this.rows.filter((r) => r.id !== id);
  }
}

function setup(mocks: {
  cultivos?: Row[];
  variedades?: Row[];
  labores?: Row[];
  categorias?: Row[];
  referenciados?: { cultivos?: Set<number>; labores?: Set<number> };
}) {
  const cultivoRepo = new FakeRepo(
    mocks.cultivos ?? [],
    mocks.referenciados?.cultivos,
  );
  const variedadRepo = new FakeRepo(mocks.variedades ?? []);
  const laborRepo = new FakeRepo(
    mocks.labores ?? [],
    mocks.referenciados?.labores,
  );
  const vacio = () => new FakeRepo([]);
  const svc = new LimpiezaService(
    cultivoRepo as never,
    variedadRepo as never,
    laborRepo as never,
    vacio() as never,
    vacio() as never,
    vacio() as never,
    new FakeRepo(mocks.categorias ?? []) as never,
  );
  return { svc, cultivoRepo, variedadRepo, laborRepo };
}

const propio = (id: number, nombre: string): Row => ({
  id,
  nombre,
  uidPropietario: "asesor1",
  idEmpresa: null,
});

describe("LimpiezaService", () => {
  it("asesor borra sólo lo propio con el prefijo de la corrida", async () => {
    const { svc, cultivoRepo } = setup({
      cultivos: [
        propio(1, "E2e-mxy1 Item abc"),
        {
          id: 2,
          nombre: "E2e-mxy1 Item def",
          uidPropietario: "asesor2",
          idEmpresa: null,
        },
        {
          id: 3,
          nombre: "E2e-mxy1 Item ghi",
          uidPropietario: null,
          idEmpresa: null,
        },
        { id: 4, nombre: "Soja", uidPropietario: "asesor1", idEmpresa: null },
      ],
    });
    const res = await svc.limpiar("E2E-mxy1", asesor1);
    expect(res.eliminados.cultivos).toBe(1);
    expect(res.omitidos.cultivos).toBe(2);
    expect(cultivoRepo.deleted).toEqual([1]);
  });

  it("sys-admin borra también lo global y lo de otros", async () => {
    const { svc } = setup({
      cultivos: [
        propio(1, "E2e-mxy1 Item abc"),
        {
          id: 2,
          nombre: "E2e-mxy1 Item def",
          uidPropietario: "asesor2",
          idEmpresa: null,
        },
        {
          id: 3,
          nombre: "E2e-mxy1 Item ghi",
          uidPropietario: null,
          idEmpresa: null,
        },
      ],
    });
    const res = await svc.limpiar("E2E-mxy1", sys);
    expect(res.eliminados.cultivos).toBe(3);
  });

  it("productor no borra nada", async () => {
    const { svc } = setup({ cultivos: [propio(1, "E2e-mxy1 Item abc")] });
    const res = await svc.limpiar("E2E-mxy1", productor);
    expect(res.eliminados.cultivos).toBe(0);
    expect(res.omitidos.cultivos).toBe(1);
  });

  it("prefijo amplio E2E- purga todo lo generado propio", async () => {
    const { svc, cultivoRepo } = setup({
      cultivos: [
        propio(1, "E2e-aaa Item x"),
        propio(2, "E2e-bbb Item y"),
        propio(3, "Trigo"),
      ],
    });
    const res = await svc.limpiar("E2E-", asesor1);
    expect(res.eliminados.cultivos).toBe(2);
    expect(cultivoRepo.deleted).toEqual([1, 2]);
  });

  it("prefijos inválidos -> BadRequest", async () => {
    const { svc } = setup({});
    for (const p of ["", "SOJA", "E2", "E2E %", "../etc", "E2E-mxy1; DROP"]) {
      await expect(svc.limpiar(p, sys)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    }
  });

  it("ítem referenciado (FK) se omite sin romper el resto", async () => {
    const { svc, laborRepo } = setup({
      labores: [propio(1, "E2e-mxy1 Labor a"), propio(2, "E2e-mxy1 Labor b")],
      referenciados: { labores: new Set([1]) },
    });
    const res = await svc.limpiar("E2E-mxy1", asesor1);
    expect(res.eliminados.labores).toBe(1);
    expect(res.omitidos.labores).toBe(1);
    expect(laborRepo.deleted).toEqual([2]);
  });

  it("variedades hijas de un cultivo borrable se borran aunque no tengan prefijo", async () => {
    const { svc, variedadRepo } = setup({
      cultivos: [propio(10, "E2e-mxy1 Cultivo a")],
      variedades: [
        {
          id: 100,
          idCultivo: 10,
          nombre: "Nombre real",
          uidPropietario: "asesor1",
          idEmpresa: null,
        },
        {
          id: 101,
          idCultivo: 999,
          nombre: "E2e-mxy1 Var",
          uidPropietario: "asesor1",
          idEmpresa: null,
        },
      ],
    });
    const res = await svc.limpiar("E2E-mxy1", asesor1);
    expect(res.eliminados.variedades).toBe(2);
    expect(variedadRepo.deleted.sort()).toEqual([100, 101]);
  });

  it("categorías: sólo sys-admin", async () => {
    const { svc } = setup({
      categorias: [{ id: 1, nombre: "E2e-mxy1 Categoria" }],
    });
    const porAsesor = await svc.limpiar("E2E-mxy1", asesor1);
    expect(porAsesor.eliminados.categorias).toBe(0);
    const { svc: svc2 } = setup({
      categorias: [{ id: 1, nombre: "E2e-mxy1 Categoria" }],
    });
    const porSys = await svc2.limpiar("E2E-mxy1", sys);
    expect(porSys.eliminados.categorias).toBe(1);
    void asesor2;
  });
});
