import { Body, Controller, Post, Request, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { FirebaseGuard } from "../auth/guards/firebase.guard";
import { PermissionsGuard } from "../auth/guards/permissions.guard";
import { RolesGuard } from "../auth/guards/roles.guard";
import { Roles } from "../auth/decorators/roles.decorator";
import { Roles as RolesConst } from "../constantes";
import { LimpiarE2eDto } from "./dto/limpiar-e2e.dto";
import { LimpiezaService } from "./limpieza.service";

@ApiTags("e2e")
@Controller("e2e")
@UseGuards(FirebaseGuard, PermissionsGuard, RolesGuard)
@ApiBearerAuth()
export class LimpiezaController {
  constructor(private readonly limpiezaService: LimpiezaService) {}

  @Post("limpiar")
  @Roles(RolesConst.SYS_ADMIN, RolesConst.ASESOR)
  @ApiOperation({
    summary:
      "Borra físicamente los ítems E2E con el prefijo dado (sólo propios o sys-admin)",
  })
  limpiar(@Body() dto: LimpiarE2eDto, @Request() req) {
    return this.limpiezaService.limpiar(dto.prefijo, req.user);
  }
}
