import { BadRequestException } from "@nestjs/common";
import { QueryFailedError, type Repository } from "typeorm";
import {
  assertNombreUnico,
  capitalizarNombre,
  normalizeNombre,
  translateUniqueViolation,
} from "./nombre";

interface Item {
  id: number;
  nombre: string;
  idEmpresa: number | null;
  uidPropietario: string | null;
  activo: boolean;
}

function fakeRepo(conflict: boolean) {
  const qb = {
    where: jest.fn(() => qb),
    andWhere: jest.fn(() => qb),
    getOne: jest.fn().mockResolvedValue(conflict ? { id: 99 } : null),
  };
  const repo = {
    createQueryBuilder: jest.fn(() => qb),
  } as unknown as Repository<Item>;
  return { repo, qb };
}

const conds = (qb: ReturnType<typeof fakeRepo>["qb"]) =>
  qb.andWhere.mock.calls.map((c) => String(c[0])).join(" | ");

describe("normalizeNombre / capitalizarNombre", () => {
  it("normalizeNombre: primera en mayúscula, resto minúscula, recorta", () => {
    expect(normalizeNombre("  MAÍZ tardío ")).toBe("Maíz tardío");
    expect(normalizeNombre("")).toBe("");
    expect(normalizeNombre("   ")).toBe("");
  });

  it("capitalizarNombre capitaliza cada palabra salvo 'y'", () => {
    expect(capitalizarNombre("establecimiento LA PRAdera y campos")).toBe(
      "Establecimiento La Pradera y Campos",
    );
    expect(capitalizarNombre(null)).toBe("");
    expect(capitalizarNombre(undefined)).toBe("");
  });
});

describe("assertNombreUnico", () => {
  it("global: solo choca con otro global", async () => {
    const { repo, qb } = fakeRepo(false);
    await assertNombreUnico(repo, "Soja", null);
    expect(qb.where).toHaveBeenCalledWith("LOWER(x.nombre) = :lower", {
      lower: "soja",
    });
    expect(conds(qb)).toContain("x.id_empresa IS NULL");
    expect(conds(qb)).toContain("x.uid_propietario IS NULL");
  });

  it("asesor: choca con global o con el mismo asesor (param uid)", async () => {
    const { repo, qb } = fakeRepo(false);
    await assertNombreUnico(repo, "Soja", null, undefined, "uid-9");
    expect(conds(qb)).toContain("x.uid_propietario = :uid");
    expect(qb.andWhere).toHaveBeenCalledWith(expect.any(String), {
      uid: "uid-9",
    });
  });

  it("empresa: choca con global o con la misma empresa (param idEmpresa)", async () => {
    const { repo, qb } = fakeRepo(false);
    await assertNombreUnico(repo, "Soja", 7);
    expect(qb.andWhere).toHaveBeenCalledWith(expect.any(String), {
      idEmpresa: 7,
    });
  });

  it("excludeId agrega la condición de exclusión", async () => {
    const { repo, qb } = fakeRepo(false);
    await assertNombreUnico(repo, "Soja", 7, 42);
    expect(qb.andWhere).toHaveBeenCalledWith("x.id <> :excludeId", {
      excludeId: 42,
    });
  });

  it("nombre vacío no consulta", async () => {
    const { repo, qb } = fakeRepo(true);
    await assertNombreUnico(repo, "   ", null);
    expect(qb.getOne).not.toHaveBeenCalled();
  });

  it("con conflicto lanza BadRequest con el ámbito en el mensaje", async () => {
    const { repo } = fakeRepo(true);
    await expect(assertNombreUnico(repo, "Soja", null)).rejects.toThrow(
      BadRequestException,
    );
    await expect(assertNombreUnico(repo, "Soja", null)).rejects.toThrow(
      /global/,
    );
  });
});

describe("translateUniqueViolation", () => {
  it("traduce 23505 a BadRequest y relanza otros errores", () => {
    const qfe = new QueryFailedError("INSERT", [], new Error("dup"));
    (qfe as unknown as { code?: string }).code = "23505";
    expect(() => translateUniqueViolation(qfe, "ítem")).toThrow(
      BadRequestException,
    );

    const otro = new Error("boom");
    expect(() => translateUniqueViolation(otro, "ítem")).toThrow("boom");
  });
});
