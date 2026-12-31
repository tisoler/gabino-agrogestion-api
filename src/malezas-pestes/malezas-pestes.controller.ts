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
import { MalezasPestesService } from "./malezas-pestes.service";
import { CreateMalezaPesteDto } from "./dto/create-maleza-peste.dto";
import { UpdateMalezaPesteDto } from "./dto/update-maleza-peste.dto";
import { FirebaseGuard } from "../auth/guards/firebase.guard";
import { PermissionsGuard } from "../auth/guards/permissions.guard";
import { Permissions } from "../auth/decorators/permissions.decorator";

@ApiTags("malezas-pestes")
@Controller("malezas-pestes")
@UseGuards(FirebaseGuard, PermissionsGuard)
@ApiBearerAuth()
export class MalezasPestesController {
  constructor(private readonly service: MalezasPestesService) {}

  @Post()
  @Permissions("escritura:maleza-peste")
  @ApiOperation({
    summary: "Crear un término del catálogo (global/asesor/empresa)",
  })
  create(@Body() dto: CreateMalezaPesteDto, @Request() req) {
    return this.service.create(dto, req.user, req.user?.currentEmpresaId);
  }

  @Get()
  @Permissions("lectura:maleza-peste")
  @ApiOperation({
    summary: "Listar malezas y pestes del catálogo (admin/asesor)",
  })
  @ApiQuery({ name: "soloActivas", required: false })
  @ApiQuery({ name: "currentEmpresaId", required: false, type: Number })
  @ApiQuery({
    name: "scope",
    required: false,
    description: "global | asesor | empresa (catálogo)",
  })
  @ApiQuery({ name: "uidAsesor", required: false })
  @ApiQuery({
    name: "categoria",
    required: false,
    description: "maleza | peste",
  })
  findAll(
    @Request() req,
    @Query("soloActivas") soloActivas?: string,
    @Query("currentEmpresaId") currentEmpresaId?: string,
    @Query("scope") scope?: string,
    @Query("uidAsesor") uidAsesor?: string,
    @Query("categoria") categoria?: string,
  ) {
    return this.service.findAll(req.user, {
      soloActivas: soloActivas === "true" || soloActivas === "1",
      currentEmpresaId: currentEmpresaId ? Number(currentEmpresaId) : undefined,
      scope,
      uidAsesor,
      categoria,
    });
  }

  @Get("opciones")
  @Permissions("lectura:maleza-peste")
  @ApiOperation({
    summary: "Opciones activas para selects (soloActivas por defecto)",
  })
  findOpciones(
    @Request() req,
    @Query("currentEmpresaId") currentEmpresaId?: string,
    @Query("categoria") categoria?: string,
  ) {
    return this.service.findAll(req.user, {
      soloActivas: true,
      currentEmpresaId: currentEmpresaId ? Number(currentEmpresaId) : undefined,
      categoria,
    });
  }

  @Get(":id")
  @Permissions("lectura:maleza-peste")
  @ApiOperation({ summary: "Obtener un término por id" })
  findOne(@Param("id", ParseIntPipe) id: number) {
    return this.service.findOne(id);
  }

  @Patch(":id")
  @Permissions("escritura:maleza-peste")
  @ApiOperation({
    summary: "Actualizar un término (nombre, categoría, activo, alcance)",
  })
  update(
    @Param("id", ParseIntPipe) id: number,
    @Body() dto: UpdateMalezaPesteDto,
    @Request() req,
  ) {
    return this.service.update(id, dto, req.user);
  }
}
