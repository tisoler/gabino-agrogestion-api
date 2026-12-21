import { BadRequestException, ForbiddenException } from "@nestjs/common";
import type { SelectQueryBuilder } from "typeorm";
import { Roles } from "src/constantes";
import type { FirestoreCacheService } from "../cache/firestore-cache.service";
import {
  aplicarVisibilidadAlcance,
  exigirEdicionAlcance,
  resolverAlcanceCambio,
  resolverAlcanceCreate,
} from "./alcance";

const sys = { id: "sys1", roles: [Roles.SYS_ADMIN], idEmpresas: [] };
const asesor = { id: "asesor1", roles: [Roles.ASESOR], idEmpresas: [1, 2] };
const asesorAdmin = {
  id: "aa1",
  roles: [Roles.ASESOR_ADMIN],
  idEmpresas: [1, 2],
};
const productor = { id: "prod1", roles: [Roles.PRODUCTOR], idEmpresas: [1] };

function fakeCache(authPorUid: Record<string, unknown> = {}) {
  return {
    getOrLoadAuth: jest.fn(async (uid: string) => authPorUid[uid] ?? null),
    getOrLoadUsuarios: jest.fn(async () => [
      { uid: "asesor1", roles: [Roles.ASESOR], idEmpresas: [5] },
      { uid: "asesor2", roles: [Roles.ASESOR], idEmpresas: [5] },
      { uid: "prod1", roles: [Roles.PRODUCTOR], idEmpresas: [5] },
    ]),
  } as unknown as FirestoreCacheService;
}

describe("resolverAlcanceCreate", () => {
  it("global: solo sys-admin", async () => {
    await expect(
      resolverAlcanceCreate({
        alcance: "global",
        user: sys,
        cache: fakeCache(),
      }),
    ).resolves.toEqual({ uidPropietario: null, idEmpresa: null });
    await expect(
      resolverAlcanceCreate({
        alcance: "global",
        user: asesor,
        cache: fakeCache(),
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("asesor: el asesor se asigna a sí mismo; sys-admin necesita uidAsesor asesor", async () => {
    await expect(
      resolverAlcanceCreate({
        alcance: "asesor",
        user: asesor,
        cache: fakeCache(),
      }),
    ).resolves.toEqual({ uidPropietario: "asesor1", idEmpresa: null });

    const cache = fakeCache({
      asesor9: {
        idEmpresas: [],
        roles: [Roles.ASESOR],
        permisos: [],
        nombreUsuario: null,
      },
    });
    await expect(
      resolverAlcanceCreate({
        alcance: "asesor",
        user: sys,
        uidAsesor: "asesor9",
        cache,
      }),
    ).resolves.toEqual({ uidPropietario: "asesor9", idEmpresa: null });

    await expect(
      resolverAlcanceCreate({
        alcance: "asesor",
        user: sys,
        cache: fakeCache(),
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      resolverAlcanceCreate({
        alcance: "asesor",
        user: productor,
        cache: fakeCache(),
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("empresa: usa el DTO o la empresa actual; sin empresa (no sys) falla", async () => {
    await expect(
      resolverAlcanceCreate({
        alcance: "empresa",
        idEmpresa: 7,
        user: asesor,
        cache: fakeCache(),
      }),
    ).resolves.toEqual({ uidPropietario: null, idEmpresa: 7 });
    await expect(
      resolverAlcanceCreate({
        user: productor,
        currentEmpresaId: 1,
        cache: fakeCache(),
      }),
    ).resolves.toEqual({ uidPropietario: null, idEmpresa: 1 });
    await expect(
      resolverAlcanceCreate({ user: productor, cache: fakeCache() }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("asesor-admin se comporta como asesor: crea de asesor propio, no global", async () => {
    await expect(
      resolverAlcanceCreate({
        alcance: "asesor",
        user: asesorAdmin,
        cache: fakeCache(),
      }),
    ).resolves.toEqual({ uidPropietario: "aa1", idEmpresa: null });
    await expect(
      resolverAlcanceCreate({
        alcance: "global",
        user: asesorAdmin,
        cache: fakeCache(),
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    // sys-admin puede crear un ítem del asesor-admin como asesor válido.
    const cache = fakeCache({
      aa1: {
        idEmpresas: [],
        roles: [Roles.ASESOR_ADMIN],
        permisos: [],
        nombreUsuario: null,
      },
    });
    await expect(
      resolverAlcanceCreate({
        alcance: "asesor",
        uidAsesor: "aa1",
        user: sys,
        cache,
      }),
    ).resolves.toEqual({ uidPropietario: "aa1", idEmpresa: null });
  });

  it("alcance inválido -> BadRequest", async () => {
    await expect(
      resolverAlcanceCreate({
        alcance: "raro" as never,
        user: sys,
        cache: fakeCache(),
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe("resolverAlcanceCambio", () => {
  const actual = { uidPropietario: null, idEmpresa: 1 };

  it("sin alcance provisto devuelve null (no cambia)", async () => {
    await expect(
      resolverAlcanceCambio({ actual, user: sys, cache: fakeCache() }),
    ).resolves.toBeNull();
  });

  it("empresa: no sys-admin solo a empresas propias", async () => {
    await expect(
      resolverAlcanceCambio({
        alcance: "empresa",
        idEmpresa: 2,
        actual,
        user: asesor,
        cache: fakeCache(),
      }),
    ).resolves.toEqual({ uidPropietario: null, idEmpresa: 2 });
    await expect(
      resolverAlcanceCambio({
        alcance: "empresa",
        idEmpresa: 99,
        actual,
        user: asesor,
        cache: fakeCache(),
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("global/asesor: permisos por rol", async () => {
    await expect(
      resolverAlcanceCambio({
        alcance: "global",
        actual,
        user: asesor,
        cache: fakeCache(),
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      resolverAlcanceCambio({
        alcance: "asesor",
        actual,
        user: asesor,
        cache: fakeCache(),
      }),
    ).resolves.toEqual({ uidPropietario: "asesor1", idEmpresa: null });
  });
});

describe("exigirEdicionAlcance", () => {
  it("sys-admin edita todo; asesor solo lo propio; global nunca para no-sys", () => {
    expect(() =>
      exigirEdicionAlcance(
        { uidPropietario: "otro", idEmpresa: null },
        sys,
        [],
        "ítem",
      ),
    ).not.toThrow();
    expect(() =>
      exigirEdicionAlcance(
        { uidPropietario: "asesor1", idEmpresa: null },
        asesor,
        [1],
        "ítem",
      ),
    ).not.toThrow();
    expect(() =>
      exigirEdicionAlcance(
        { uidPropietario: "otro", idEmpresa: null },
        asesor,
        [1],
        "ítem",
      ),
    ).toThrow(ForbiddenException);
    expect(() =>
      exigirEdicionAlcance(
        { uidPropietario: null, idEmpresa: null },
        asesor,
        [1],
        "ítem",
      ),
    ).toThrow(ForbiddenException);
    expect(() =>
      exigirEdicionAlcance(
        { uidPropietario: null, idEmpresa: 5 },
        productor,
        [1],
        "ítem",
      ),
    ).toThrow(ForbiddenException);
    expect(() =>
      exigirEdicionAlcance(
        { uidPropietario: null, idEmpresa: 1 },
        productor,
        [1],
        "ítem",
      ),
    ).not.toThrow();
  });
});

describe("exigirEdicionAlcance (asesor-admin fuera de Variedades)", () => {
  it("asesor-admin no es sys-admin: no edita globales ni ítems de otro asesor", () => {
    expect(() =>
      exigirEdicionAlcance(
        { uidPropietario: null, idEmpresa: null },
        asesorAdmin,
        [1],
        "ítem",
      ),
    ).toThrow(ForbiddenException);
    expect(() =>
      exigirEdicionAlcance(
        { uidPropietario: "otro", idEmpresa: null },
        asesorAdmin,
        [1],
        "ítem",
      ),
    ).toThrow(ForbiddenException);
    expect(() =>
      exigirEdicionAlcance(
        { uidPropietario: "aa1", idEmpresa: null },
        asesorAdmin,
        [1],
        "ítem",
      ),
    ).not.toThrow();
  });
});

describe("aplicarVisibilidadAlcance", () => {
  function fakeQb() {
    const qb = { andWhere: jest.fn(() => qb) };
    return { qb: qb as unknown as SelectQueryBuilder<unknown>, raw: qb };
  }

  it("incluye global, empresas propias, propio uid y asesores de la empresa de contexto", async () => {
    const { qb, raw } = fakeQb();
    await aplicarVisibilidadAlcance({
      qb,
      alias: "x",
      user: asesor,
      ids: [1, 2],
      currentEmpresaId: 5,
      cache: fakeCache(),
    });
    const all = raw.andWhere.mock.calls.map((c) => JSON.stringify(c)).join(" ");
    expect(all).toContain("x.uid_propietario IS NULL");
    expect(all).toContain("alcanceIds");
    expect(all).toContain("asesor1");
    expect(all).toContain("asesor2");
  });

  it("soloConDuenio excluye global y empresas", async () => {
    const { qb, raw } = fakeQb();
    await aplicarVisibilidadAlcance({
      qb,
      alias: "x",
      user: asesor,
      ids: [1],
      cache: fakeCache(),
      soloConDuenio: true,
    });
    const all = raw.andWhere.mock.calls.map((c) => JSON.stringify(c)).join(" ");
    expect(all).not.toContain("alcanceIds");
    expect(all).toContain("alcanceUid");
  });

  it("sin condiciones (soloConDuenio sin uid) -> 1 = 0", async () => {
    const { qb, raw } = fakeQb();
    await aplicarVisibilidadAlcance({
      qb,
      alias: "x",
      user: { id: null, roles: [] },
      ids: [],
      cache: fakeCache(),
      soloConDuenio: true,
    });
    expect(raw.andWhere).toHaveBeenCalledWith("1 = 0");
  });
});
