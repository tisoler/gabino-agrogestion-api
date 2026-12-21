import { BadRequestException } from "@nestjs/common";
import type { Repository } from "typeorm";
import type { Campo } from "../entities/campo.entity";
import { CamposService } from "./campos.service";

function fakeRepo(opts: { conflict?: boolean; savedId?: number } = {}) {
  const qb = {
    where: jest.fn(() => qb),
    andWhere: jest.fn(() => qb),
    getOne: jest.fn().mockResolvedValue(opts.conflict ? { id: 99 } : null),
  };
  const repo = {
    createQueryBuilder: jest.fn(() => qb),
    create: jest.fn((v: unknown) => v),
    save: jest.fn(async (v: unknown) => ({
      id: opts.savedId ?? 42,
      ...(v as object),
    })),
    findOne: jest.fn(),
    find: jest.fn(),
  } as unknown as Repository<Campo>;
  return { repo, qb, raw: repo as unknown as Record<string, jest.Mock> };
}

describe("CamposService.create (unicidad scoped a productor)", () => {
  it("crea normalizando el nombre y filtra por empresa", async () => {
    const { repo, qb } = fakeRepo();
    const svc = new CamposService(repo);
    const saved = await svc.create({
      nombre: "  campo DOS ",
      idEmpresa: 7,
    } as never);
    expect(saved).toMatchObject({ id: 42, nombre: "Campo dos", idEmpresa: 7 });
    expect(qb.andWhere).toHaveBeenCalledWith("c.id_empresa = :idEmpresa", {
      idEmpresa: 7,
    });
  });

  it("sin empresa filtra globales (IS NULL)", async () => {
    const { repo, qb } = fakeRepo();
    const svc = new CamposService(repo);
    await svc.create({ nombre: "Sur", idEmpresa: null as never });
    expect(qb.andWhere).toHaveBeenCalledWith("c.id_empresa IS NULL");
  });

  it("conflicto en el mismo productor -> BadRequest", async () => {
    const { repo } = fakeRepo({ conflict: true });
    const svc = new CamposService(repo);
    await expect(
      svc.create({ nombre: "Norte", idEmpresa: 7 } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
