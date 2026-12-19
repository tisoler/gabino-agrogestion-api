import {
  Body,
  Controller,
  Delete,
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
import { ReportesService } from "./reportes.service";
import { CreateReporteDto } from "./dto/create-reporte.dto";
import { UpdatePrecioSojaDto } from "./dto/update-precio-soja.dto";
import { FirebaseGuard } from "../auth/guards/firebase.guard";
import { PermissionsGuard } from "../auth/guards/permissions.guard";
import { Permissions } from "../auth/decorators/permissions.decorator";

@ApiTags("reportes")
@Controller("reportes")
@UseGuards(FirebaseGuard, PermissionsGuard)
@ApiBearerAuth()
export class ReportesController {
  constructor(private readonly service: ReportesService) {}

  @Post()
  @Permissions("escritura:reporte")
  @ApiOperation({
    summary: "Crear un reporte (Resumen Campaña o Detalle asesoramiento)",
  })
  create(@Body() dto: CreateReporteDto, @Request() req) {
    return this.service.create(req.user, dto);
  }

  @Get("producciones")
  @Permissions("lectura:reporte")
  @ApiOperation({
    summary:
      "Producciones candidatas (lotes y producciones con datos calculados) para armar un reporte",
  })
  @ApiQuery({ name: "empresaId", required: true, type: Number })
  @ApiQuery({ name: "campania", required: true, type: String })
  producciones(
    @Request() req,
    @Query("empresaId") empresaId?: string,
    @Query("campania") campania?: string,
  ) {
    return this.service.producciones(
      req.user,
      Number(empresaId),
      String(campania || ""),
    );
  }

  @Get()
  @Permissions("lectura:reporte")
  @ApiOperation({ summary: "Listar reportes visibles" })
  @ApiQuery({ name: "empresaId", required: false, type: Number })
  @ApiQuery({
    name: "empresaIds",
    required: false,
    description: "IDs de productores separados por coma",
  })
  @ApiQuery({ name: "campania", required: false, type: String })
  @ApiQuery({
    name: "campanias",
    required: false,
    description: "Períodos separados por coma (ej: 25/26,26/27)",
  })
  @ApiQuery({ name: "tipo", required: false, type: String })
  @ApiQuery({
    name: "tipos",
    required: false,
    description:
      "Tipos separados por coma (resumen_campania,detalle_asesoramiento)",
  })
  findAll(
    @Request() req,
    @Query("empresaId") empresaId?: string,
    @Query("campania") campania?: string,
    @Query("empresaIds") empresaIds?: string,
    @Query("campanias") campanias?: string,
    @Query("tipo") tipo?: string,
    @Query("tipos") tipos?: string,
  ) {
    const parseIds = (s?: string): number[] | undefined =>
      s
        ? s
            .split(",")
            .map((n) => Number(n.trim()))
            .filter((n) => Number.isFinite(n))
        : undefined;
    const parseStrings = (s?: string): string[] | undefined =>
      s
        ? s
            .split(",")
            .map((v) => v.trim())
            .filter(Boolean)
        : undefined;
    return this.service.findAll(req.user, {
      empresaId: empresaId ? Number(empresaId) : undefined,
      empresaIds: parseIds(empresaIds),
      campania: campania || undefined,
      campanias: parseStrings(campanias),
      tipo: tipo || undefined,
      tipos: parseStrings(tipos),
    });
  }

  @Get(":id")
  @Permissions("lectura:reporte")
  @ApiOperation({ summary: "Obtener un reporte con sus valores calculados" })
  findOne(@Param("id", ParseIntPipe) id: number, @Request() req) {
    return this.service.findOne(req.user, id);
  }

  @Patch(":id")
  @Permissions("escritura:reporte")
  @ApiOperation({ summary: "Actualizar un reporte (cabecera y filas)" })
  update(
    @Param("id", ParseIntPipe) id: number,
    @Body() dto: CreateReporteDto,
    @Request() req,
  ) {
    return this.service.update(req.user, id, dto);
  }

  @Post(":id/precio-soja/refrescar")
  @Permissions("escritura:reporte")
  @ApiOperation({ summary: "Refrescar el precio Soja desde la pizarra" })
  refrescarPrecioSoja(@Param("id", ParseIntPipe) id: number, @Request() req) {
    return this.service.refrescarPrecioSoja(req.user, id);
  }

  @Patch(":id/precio-soja")
  @Permissions("escritura:reporte")
  @ApiOperation({ summary: "Editar a mano el precio Soja ($/qq)" })
  updatePrecioSoja(
    @Param("id", ParseIntPipe) id: number,
    @Body() dto: UpdatePrecioSojaDto,
    @Request() req,
  ) {
    return this.service.updatePrecioSoja(req.user, id, dto);
  }

  @Delete(":id")
  @Permissions("escritura:reporte")
  @ApiOperation({ summary: "Eliminar (soft) un reporte" })
  remove(@Param("id", ParseIntPipe) id: number, @Request() req) {
    return this.service.remove(req.user, id);
  }
}
