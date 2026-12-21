import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { ROLES_KEY } from "../decorators/roles.decorator";
import { Roles, type Role } from "../../constantes";

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.getAllAndOverride<Role[] | undefined>(
      ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!requiredRoles || requiredRoles.length === 0) {
      return true;
    }

    const request = context.switchToHttp().getRequest();
    const user = request.user;

    if (!user) {
      throw new ForbiddenException("Usuario no autenticado");
    }

    const userRoles: string[] = user.roles || [];
    // asesor-admin satisface cualquier requerimiento de asesor (en Variedades
    // actúa como sys-admin, pero esos endpoints no usan @Roles).
    const hasRole = requiredRoles.some(
      (role) =>
        userRoles.includes(role) ||
        (role === Roles.ASESOR && userRoles.includes(Roles.ASESOR_ADMIN)),
    );

    if (!hasRole) {
      throw new ForbiddenException(
        `Acceso restringido a roles: ${requiredRoles.join(", ")}`,
      );
    }

    return true;
  }
}
