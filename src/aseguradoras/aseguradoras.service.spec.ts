import { BadRequestException, ForbiddenException } from "@nestjs/common";
import type { Repository } from "typeorm";
import { Roles } from "src/constantes";
import type { Aseguradora } from "../entities/aseguradora.entity";
import type { FirestoreCacheService } from "../cache/firestore-cache.service";
import { AseguradorasService } from "./aseguradoras.service";

const sys = { id: "sys1", roles: [Roles.SYS_ADMIN], idEmpresas: [] };
const asesor = { id: "asesor1", roles: [Roles.ASESOR], idEmpresas: [1] };
const productor = { id: "prod1", roles: [Roles.PRODUCTOR], idEmpresas: [1] };

function fakeRepo(opts: { conflict?: boolean } = {}) {
  const qb = {
    where: jest.fn(() => qb),
    andWhere: jest.fn(() => qb),
    getOne: jest.fn().mockResolvedValue(opts.conflict ? { id: 99 } : null),
  };
  const repo = {
    createQueryBuilder: jest.fn(() => qb),
    create: jest.fn((v: unknown) => v),
    save: jest.fn(async (v: unknown) => ({ id: 5, ...(v as object) })),
    findOne: jest.fn(),
  } as unknown as Repository<Aseguradora>;
  return { repo, qb, raw: repo as unknown as Record<string, jest.Mock> };
}

const cacheFake = {
  getOrLoadAuth: jest.fn(async () => ({
    idEmpresas: [],
    roles: [Roles.ASESOR],
    permisos: [],
    nombreUsuario: null,
  })),
  getOrLoadUsuarios: jest.fn(async () => []),
} as unknown as FirestoreCacheService;

describe("AseguradorasService.create (alcance)", () => {
  it("sys-admin crea global", async () => {
    const { repo } = fakeRepo();
    const svc = new AseguradorasService(repo, cacheFake);
    await expect(
      svc.create({ nombre: "La Dulce" }, sys),
    ).resolves.toMatchObject({
      nombre: "La Dulce",
      uidPropietario: null,
      idEmpresa: null,
    });
  });

  it("asesor crea de asesor (todos sus productores) sin pasar uid", async () => {
    const { repo } = fakeRepo();
    const svc = new AseguradorasService(repo, cacheFake);
    await expect(
      svc.create({ nombre: "Seguros SA", alcance: "asesor" }, asesor),
    ).resolves.toMatchObject({ uidPropietario: "asesor1", idEmpresa: null });
  });

  it("admin crea de empresa (productor)", async () => {
    const { repo } = fakeRepo();
    const svc = new AseguradorasService(repo, cacheFake);
    await expect(
      svc.create({ nombre: "Local", alcance: "empresa", idEmpresa: 7 }, sys),
    ).resolves.toMatchObject({ uidPropietario: null, idEmpresa: 7 });
  });

  it("productor no puede crear global ni de asesor", async () => {
    const { repo } = fakeRepo();
    const svc = new AseguradorasService(repo, cacheFake);
    await expect(
      svc.create({ nombre: "X", alcance: "global" }, productor),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      svc.create({ nombre: "X", alcance: "asesor" }, productor),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("nombre duplicado en el ámbito -> BadRequest", async () => {
    const { repo } = fakeRepo({ conflict: true });
    const svc = new AseguradorasService(repo, cacheFake);
    await expect(
      svc.create({ nombre: "La Dulce" }, sys),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe("AseguradorasService.update", () => {
  it("renombra y activa/desactiva respetando edición por alcance", async () => {
    const { repo, raw } = fakeRepo();
    const existente = {
      id: 9,
      nombre: "Vieja",
      uidPropietario: "asesor1",
      idEmpresa: null,
      activo: true,
    };
    raw.findOne.mockResolvedValue({ ...existente });
    const svc = new AseguradorasService(repo, cacheFake);
    await expect(
      svc.update(9, { nombre: "Nueva", activo: false }, asesor),
    ).resolves.toMatchObject({ nombre: "Nueva", activo: false });
  });

  it("asesor no edita la de otro asesor", async () => {
    const { repo, raw } = fakeRepo();
    raw.findOne.mockResolvedValue({
      id: 9,
      nombre: "Ajena",
      uidPropietario: "asesor2",
      idEmpresa: null,
      activo: true,
    });
    const svc = new AseguradorasService(repo, cacheFake);
    await expect(
      svc.update(9, { activo: false }, asesor),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
