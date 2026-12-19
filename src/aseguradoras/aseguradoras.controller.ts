import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Request,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from "@nestjs/swagger";
import { AseguradorasService } from "./aseguradoras.service";
import { CreateAseguradoraDto } from "./dto/create-aseguradora.dto";
import { UpdateAseguradoraDto } from "./dto/update-aseguradora.dto";
import { FirebaseGuard } from "../auth/guards/firebase.guard";
import { PermissionsGuard } from "../auth/guards/permissions.guard";
import { Permissions } from "../auth/decorators/permissions.decorator";

@ApiTags("aseguradoras")
@Controller("aseguradoras")
@UseGuards(FirebaseGuard, PermissionsGuard)
@ApiBearerAuth()
export class AseguradorasController {
  constructor(private readonly service: AseguradorasService) {}

  @Post()
  @Permissions("escritura:costo")
  @ApiOperation({
    summary: "Crear una empresa de seguros (global/asesor/empresa)",
  })
  create(@Body() dto: CreateAseguradoraDto, @Request() req) {
    return this.service.create(dto, req.user, req.user?.currentEmpresaId);
  }

  @Get()
  @Permissions("lectura:costo")
  @ApiOperation({ summary: "Listar aseguradoras del catálogo (admin/asesor)" })
  @ApiQuery({ name: "soloActivas", required: false })
  @ApiQuery({ name: "currentEmpresaId", required: false, type: Number })
  @ApiQuery({
    name: "scope",
    required: false,
    description: "global | asesor | empresa (catálogo)",
  })
  @ApiQuery({ name: "uidAsesor", required: false })
  findAll(
    @Request() req,
    @Query("soloActivas") soloActivas?: string,
    @Query("currentEmpresaId") currentEmpresaId?: string,
    @Query("scope") scope?: string,
    @Query("uidAsesor") uidAsesor?: string,
  ) {
    return this.service.findAll(req.user, {
      soloActivas: soloActivas === "true" || soloActivas === "1",
      currentEmpresaId: currentEmpresaId ? Number(currentEmpresaId) : undefined,
      scope,
      uidAsesor,
    });
  }

  @Get("opciones")
  @Permissions("lectura:campania")
  @ApiOperation({ summary: "Opciones de aseguradora para producir/planilla" })
  findOpciones(
    @Request() req,
    @Query("soloActivas") soloActivas?: string,
    @Query("currentEmpresaId") currentEmpresaId?: string,
  ) {
    return this.service.findAll(req.user, {
      soloActivas: soloActivas === "true" || soloActivas === "1",
      currentEmpresaId: currentEmpresaId ? Number(currentEmpresaId) : undefined,
    });
  }

  @Get(":id")
  @Permissions("lectura:campania")
  @ApiOperation({ summary: "Obtener una empresa de seguros por id" })
  findOne(@Param("id", ParseIntPipe) id: number) {
    return this.service.findOne(id);
  }

  @Patch(":id")
  @Permissions("escritura:costo")
  @ApiOperation({
    summary: "Actualizar una empresa de seguros (nombre, activo, alcance)",
  })
  update(
    @Param("id", ParseIntPipe) id: number,
    @Body() dto: UpdateAseguradoraDto,
    @Request() req,
  ) {
    return this.service.update(id, dto, req.user);
  }
}
