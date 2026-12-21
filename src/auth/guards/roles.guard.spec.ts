import { ForbiddenException } from "@nestjs/common";
import type { Reflector } from "@nestjs/core";
import { RolesGuard } from "./roles.guard";
import { Roles } from "src/constantes";

function setup(requiredRoles: string[], userRoles: string[]) {
  const reflector = {
    getAllAndOverride: jest.fn(() => requiredRoles),
  } as unknown as Reflector;
  const guard = new RolesGuard(reflector);
  const ctx = {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({
      getRequest: () => ({ user: { roles: userRoles } }),
    }),
  } as never;
  return { guard, ctx };
}

describe("RolesGuard (asesor-admin)", () => {
  it("asesor-admin satisface un requerimiento de asesor", () => {
    const { guard, ctx } = setup(
      [Roles.SYS_ADMIN, Roles.ASESOR],
      [Roles.ASESOR_ADMIN],
    );
    expect(guard.canActivate(ctx)).toBe(true);
  });

  it("asesor-admin NO satisface un requerimiento sólo de sys-admin", () => {
    const { guard, ctx } = setup([Roles.SYS_ADMIN], [Roles.ASESOR_ADMIN]);
    expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
  });

  it("asesor no satisface sys-admin; productor no satisface asesor", () => {
    const a = setup([Roles.SYS_ADMIN], [Roles.ASESOR]);
    expect(() => a.guard.canActivate(a.ctx)).toThrow(ForbiddenException);
    const p = setup([Roles.ASESOR], [Roles.PRODUCTOR]);
    expect(() => p.guard.canActivate(p.ctx)).toThrow(ForbiddenException);
  });

  it("sin roles requeridos pasa siempre", () => {
    const { guard, ctx } = setup([], [Roles.PRODUCTOR]);
    expect(guard.canActivate(ctx)).toBe(true);
  });
});
