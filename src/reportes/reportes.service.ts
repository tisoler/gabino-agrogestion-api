import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { QueryFailedError, Repository } from "typeorm";
import { Reporte, TipoCosecha, TipoReporte } from "../entities/reporte.entity";
import { ReporteFila } from "../entities/reporte-fila.entity";
import { Empresa } from "../entities/empresa.entity";
import { Lote } from "../entities/lote.entity";
import { Campania } from "../entities/campania.entity";
import { Roles } from "../constantes";
import { calcularResultados } from "../campanias/campanias.calculos";
import { CotizacionesService } from "../cotizaciones/cotizaciones.service";
import { PizarraService } from "../facturacion/pizarra.service";
import { CreateReporteDto, ReporteFilaDto } from "./dto/create-reporte.dto";

export interface ResumenFilaCalculada {
  id: number | null;
  idLote: number;
  loteNombre: string;
  campoNombre: string | null;
  idProduccionFina: number | null;
  cultivoFinaNombre: string | null;
  idProduccionGruesa: number | null;
  cultivoGruesaNombre: string | null;
  margenBrutoHa: number | null;
  superficie: number | null;
  margenBrutoLote: number | null;
}

export interface DetalleFilaCalculada {
  id: number | null;
  idLote: number;
  loteNombre: string;
  campoNombre: string | null;
  idProduccion: number | null;
  cultivoNombre: string;
  produccionQq: number | null;
  precioQq: number | null;
  porcentajeAsesoramiento: number;
  totalAsesoramiento: number | null;
}

export interface ReporteCalculado {
  id: number | null;
  idEmpresa: number;
  empresaNombre: string;
  campania: string;
  tipo: TipoReporte;
  tipoCosecha: TipoCosecha | null;
  asesoramientoPorcentaje: number | null;
  aplicaIva: boolean;
  /** Snapshot del precio Soja ($/qq) para el EQ Soja (resumen). */
  precioSojaQq: number | null;
  filas: (ResumenFilaCalculada | DetalleFilaCalculada)[];
  totales:
    | {
        superficieTotal: number;
        margenBrutoTotal: number;
        margenBrutoMedioHa: number;
        eqSoja: number | null;
        /** Precio vigente en pizarra ($/qq), para refrescar (resumen). */
        pizarraSojaQq: number | null;
      }
    | {
        totalSinIva: number;
        iva: number;
        totalConIva: number;
        aplicaIva: boolean;
      };
}

export interface ProduccionCandidata {
  id: number;
  idLote: number;
  loteDescripcion: string;
  campoNombre: string | null;
  idCultivo: number;
  cultivoNombre: string;
  tipoCosecha: TipoCosecha | null;
  supSembrada: number;
  margenBrutoSAlquilerLote: number;
  produccionQq: number;
  precioXQq: number;
}

export interface ProduccionLote {
  id: number;
  descripcion: string | null;
  campoNombre: string | null;
}

export interface ProduccionesReporte {
  lotes: ProduccionLote[];
  producciones: ProduccionCandidata[];
}

const IVA_PCT = 0.21;

const num = (v: number | string | null | undefined): number => {
  if (v === null || v === undefined) return 0;
  const n = typeof v === "string" ? parseFloat(v) : v;
  return Number.isFinite(n) ? n : 0;
};

const round2 = (v: number): number => Math.round(v * 100) / 100;

const esAdmin = (user: any): boolean => user.roles?.includes(Roles.SYS_ADMIN);

const empresasDelUsuario = (user: any): number[] =>
  (user.idEmpresas || []).map((e: any) => Number(e));

@Injectable()
export class ReportesService {
  constructor(
    @InjectRepository(Reporte) private reporteRepo: Repository<Reporte>,
    @InjectRepository(ReporteFila) private filaRepo: Repository<ReporteFila>,
    @InjectRepository(Empresa) private empresaRepo: Repository<Empresa>,
    @InjectRepository(Lote) private loteRepo: Repository<Lote>,
    @InjectRepository(Campania) private campaniaRepo: Repository<Campania>,
    private cotizaciones: CotizacionesService,
    private pizarra: PizarraService,
  ) {}

  // ---------------------------------------------------------------------------
  // CRUD
  // ---------------------------------------------------------------------------
  async create(user: any, dto: CreateReporteDto): Promise<ReporteCalculado> {
    const { reporte } = await this.validarYNormalizar(dto, user);
    // Un solo resumen activo por productor + campaña (índice migración 048)
    // y un solo detalle activo por productor + campaña + tipo (migración 050).
    if (reporte.tipo === "resumen_campania") {
      const existente = await this.resumenActivo(
        reporte.idEmpresa,
        reporte.campania,
      );
      if (existente) {
        throw new BadRequestException(
          "Ya existe un resumen de campaña para este productor y campaña. Editá el existente.",
        );
      }
    } else if (reporte.tipoCosecha) {
      const existente = await this.detalleActivo(
        reporte.idEmpresa,
        reporte.campania,
        reporte.tipoCosecha,
      );
      if (existente) {
        throw new BadRequestException(
          "Ya existe un detalle de asesoramiento para este productor, campaña y tipo de cosecha. Editá el existente.",
        );
      }
    }
    reporte.filas = dto.filas.map((f) => this.filaDesdeDto(f));
    try {
      const saved = await this.reporteRepo.save(reporte);
      return this.computar(saved.id, user);
    } catch (e) {
      if (e instanceof QueryFailedError && (e as any).code === "23505") {
        throw new BadRequestException(
          reporte.tipo === "resumen_campania"
            ? "Ya existe un resumen de campaña para este productor y campaña. Editá el existente."
            : "Ya existe un detalle de asesoramiento para este productor, campaña y tipo de cosecha. Editá el existente.",
        );
      }
      throw e;
    }
  }

  private async detalleActivo(
    idEmpresa: number,
    campania: string,
    tipoCosecha: TipoCosecha,
  ): Promise<Reporte | null> {
    return this.reporteRepo.findOne({
      where: {
        idEmpresa,
        campania,
        tipo: "detalle_asesoramiento",
        tipoCosecha,
        activo: true,
      },
    });
  }

  private async resumenActivo(
    idEmpresa: number,
    campania: string,
  ): Promise<Reporte | null> {
    return this.reporteRepo.findOne({
      where: {
        idEmpresa,
        campania,
        tipo: "resumen_campania",
        activo: true,
      },
    });
  }

  /**
   * Al pasar una producción a cosechado: asegura que esté en el resumen de
   * su productor+campaña (creándolo si no existe). Idempotente: si ya está
   * referenciada, no hace nada; si el slot fina/gruesa del lote está ocupado
   * por otra producción, no pisa (lo resuelve el usuario en edición).
   * Nunca saca una producción del reporte.
   */
  async incluirEnResumenSiCorresponde(
    campania: Campania & {
      lote?: { idEmpresa: number } | null;
      cultivo?: { tipoCosecha?: string | null } | null;
    },
  ): Promise<void> {
    const idEmpresa = campania.lote?.idEmpresa;
    const tipo = campania.cultivo?.tipoCosecha;
    if (idEmpresa == null || (tipo !== "fina" && tipo !== "gruesa")) return;

    let reporte = await this.resumenActivo(idEmpresa, campania.campania);
    if (!reporte) {
      reporte = this.reporteRepo.create({
        idEmpresa,
        campania: campania.campania,
        tipo: "resumen_campania",
        tipoCosecha: null,
        asesoramientoPorcentaje: null,
        aplicaIva: false,
        activo: true,
      });
      try {
        reporte = await this.reporteRepo.save(reporte);
      } catch (e) {
        if (e instanceof QueryFailedError && (e as any).code === "23505") {
          reporte = await this.resumenActivo(idEmpresa, campania.campania);
          if (!reporte) throw e;
        } else {
          throw e;
        }
      }
    }

    const fila = await this.filaRepo.findOne({
      where: { idReporte: reporte.id, idLote: campania.idLote },
    });
    if (!fila) {
      await this.filaRepo.save(
        this.filaRepo.create({
          idReporte: reporte.id,
          idLote: campania.idLote,
          idProduccion: null,
          idProduccionFina: tipo === "fina" ? campania.id : null,
          idProduccionGruesa: tipo === "gruesa" ? campania.id : null,
          porcentajeAsesoramiento: null,
        }),
      );
      return;
    }
    if (tipo === "fina") {
      if (fila.idProduccionFina == null) {
        fila.idProduccionFina = campania.id;
        await this.filaRepo.save(fila);
      }
    } else if (fila.idProduccionGruesa == null) {
      fila.idProduccionGruesa = campania.id;
      await this.filaRepo.save(fila);
    }
  }

  /**
   * Al pasar una producción a cosechado: asegura que esté en el detalle de
   * asesoramiento de su productor+campaña+tipo (creándolo si no existe, con
   * el % general por defecto 1,5%). Idempotente: si la fila del lote ya
   * referencia otra producción, no pisa (lo resuelve el usuario en edición).
   * Nunca saca una producción del reporte.
   */
  async incluirEnDetalleSiCorresponde(
    campania: Campania & {
      lote?: { idEmpresa: number } | null;
      cultivo?: { tipoCosecha?: string | null } | null;
    },
  ): Promise<void> {
    const idEmpresa = campania.lote?.idEmpresa;
    const tipo = campania.cultivo?.tipoCosecha;
    if (idEmpresa == null || (tipo !== "fina" && tipo !== "gruesa")) return;
    const tipoCosecha = tipo as TipoCosecha;

    let reporte = await this.detalleActivo(
      idEmpresa,
      campania.campania,
      tipoCosecha,
    );
    if (!reporte) {
      reporte = this.reporteRepo.create({
        idEmpresa,
        campania: campania.campania,
        tipo: "detalle_asesoramiento",
        tipoCosecha,
        asesoramientoPorcentaje: 0.015,
        aplicaIva: false,
        activo: true,
      });
      try {
        reporte = await this.reporteRepo.save(reporte);
      } catch (e) {
        if (e instanceof QueryFailedError && (e as any).code === "23505") {
          reporte = await this.detalleActivo(
            idEmpresa,
            campania.campania,
            tipoCosecha,
          );
          if (!reporte) throw e;
        } else {
          throw e;
        }
      }
    }

    const pctGeneral =
      reporte.asesoramientoPorcentaje != null
        ? Number(reporte.asesoramientoPorcentaje)
        : 0.015;

    const fila = await this.filaRepo.findOne({
      where: { idReporte: reporte.id, idLote: campania.idLote },
    });
    if (!fila) {
      await this.filaRepo.save(
        this.filaRepo.create({
          idReporte: reporte.id,
          idLote: campania.idLote,
          idProduccion: campania.id,
          idProduccionFina: null,
          idProduccionGruesa: null,
          porcentajeAsesoramiento: pctGeneral,
        }),
      );
      return;
    }
    if (fila.idProduccion == null) {
      fila.idProduccion = campania.id;
      if (fila.porcentajeAsesoramiento == null) {
        fila.porcentajeAsesoramiento = pctGeneral;
      }
      await this.filaRepo.save(fila);
    }
  }

  async findAll(
    user: any,
    filters: {
      empresaId?: number;
      empresaIds?: number[];
      campania?: string;
      campanias?: string[];
      tipo?: string;
      tipos?: string[];
    } = {},
  ): Promise<
    Array<{
      id: number;
      idEmpresa: number;
      empresaNombre: string;
      campania: string;
      tipo: TipoReporte;
      tipoCosecha: TipoCosecha | null;
      asesoramientoPorcentaje: number | null;
      aplicaIva: boolean;
      filaCount: number;
      createdAt: Date;
      updatedAt: Date;
    }>
  > {
    const isAdmin = esAdmin(user);
    const userEmpresas = empresasDelUsuario(user);

    // Compatibilidad: empresaId/campania (singular) o empresaIds/campanias.
    const empresaIdsFiltro = (
      filters.empresaIds ??
      (filters.empresaId != null ? [filters.empresaId] : [])
    ).filter((n) => Number.isFinite(n));
    const campaniasFiltro = (
      filters.campanias ?? (filters.campania ? [filters.campania] : [])
    ).filter(Boolean);
    const tiposValidos: TipoReporte[] = [
      "resumen_campania",
      "detalle_asesoramiento",
    ];
    const tiposFiltro = (
      filters.tipos ?? (filters.tipo ? [filters.tipo] : [])
    ).filter((t): t is TipoReporte => (tiposValidos as string[]).includes(t));

    const qb = this.reporteRepo
      .createQueryBuilder("r")
      .leftJoinAndSelect("r.empresa", "empresa")
      .where("r.activo = :activo", { activo: true })
      .orderBy("r.updatedAt", "DESC");

    if (!isAdmin) {
      if (userEmpresas.length === 0) return [];
      if (empresaIdsFiltro.length > 0) {
        const ids = empresaIdsFiltro.filter((id) => userEmpresas.includes(id));
        if (ids.length === 0) return [];
        qb.andWhere("r.id_empresa IN (:...ids)", { ids });
      } else {
        qb.andWhere("r.id_empresa IN (:...ids)", { ids: userEmpresas });
      }
    } else if (empresaIdsFiltro.length > 0) {
      qb.andWhere("r.id_empresa IN (:...ids)", { ids: empresaIdsFiltro });
    }
    if (campaniasFiltro.length > 0) {
      qb.andWhere("r.campania IN (:...campanias)", {
        campanias: campaniasFiltro,
      });
    }
    if (tiposFiltro.length > 0) {
      qb.andWhere("r.tipo IN (:...tipos)", { tipos: tiposFiltro });
    }

    const reportes = await qb.getMany();
    if (reportes.length === 0) return [];

    const filaCounts = await this.filaRepo
      .createQueryBuilder("f")
      .select("f.id_reporte", "id_reporte")
      .addSelect("COUNT(*)", "cnt")
      .where("f.id_reporte IN (:...ids)", { ids: reportes.map((r) => r.id) })
      .groupBy("f.id_reporte")
      .getRawMany<{ id_reporte: number; cnt: string }>();

    const countBy = new Map<number, number>();
    for (const row of filaCounts)
      countBy.set(Number(row.id_reporte), Number(row.cnt));

    return reportes.map((r) => ({
      id: r.id,
      idEmpresa: r.idEmpresa,
      empresaNombre: r.empresa?.nombre || `Productor #${r.idEmpresa}`,
      campania: r.campania,
      tipo: r.tipo,
      tipoCosecha: r.tipoCosecha,
      asesoramientoPorcentaje: num(r.asesoramientoPorcentaje) || null,
      aplicaIva: r.aplicaIva,
      filaCount: countBy.get(r.id) ?? 0,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }));
  }

  async findOne(user: any, id: number): Promise<ReporteCalculado> {
    return this.computar(id, user);
  }

  async update(
    user: any,
    id: number,
    dto: CreateReporteDto,
  ): Promise<ReporteCalculado> {
    const reporte = await this.reporteOrThrow(id, user);
    const { reporte: normalizado } = await this.validarYNormalizar(dto, user);

    reporte.idEmpresa = normalizado.idEmpresa;
    reporte.campania = normalizado.campania;
    reporte.tipo = normalizado.tipo;
    reporte.tipoCosecha = normalizado.tipoCosecha;
    reporte.asesoramientoPorcentaje = normalizado.asesoramientoPorcentaje;
    reporte.aplicaIva = normalizado.aplicaIva;
    // El snapshot se preserva salvo que el editor indique lo contrario
    // (campo presente y numero): refrescar o editar a mano viene en el DTO.
    if (dto.precioSojaQq != null) reporte.precioSojaQq = dto.precioSojaQq;

    // Defensa: no puede haber otro resumen/detalle activo para la nueva clave.
    if (reporte.tipo === "resumen_campania") {
      const otro = await this.resumenActivo(
        reporte.idEmpresa,
        reporte.campania,
      );
      if (otro && otro.id !== reporte.id) {
        throw new BadRequestException(
          "Ya existe otro resumen de campaña para este productor y campaña. Editá el existente.",
        );
      }
    } else if (reporte.tipoCosecha) {
      const otro = await this.detalleActivo(
        reporte.idEmpresa,
        reporte.campania,
        reporte.tipoCosecha,
      );
      if (otro && otro.id !== reporte.id) {
        throw new BadRequestException(
          "Ya existe otro detalle de asesoramiento para este productor, campaña y tipo de cosecha. Editá el existente.",
        );
      }
    }

    await this.filaRepo.delete({ idReporte: id });
    reporte.filas = dto.filas.map((f) => this.filaDesdeDto(f));
    await this.reporteRepo.save(reporte);

    return this.computar(id, user);
  }

  async remove(user: any, id: number): Promise<{ ok: boolean }> {
    const reporte = await this.reporteOrThrow(id, user);
    reporte.activo = false;
    await this.reporteRepo.save(reporte);
    return { ok: true };
  }

  // ---------------------------------------------------------------------------
  // Producciones candidatas para los builders
  // ---------------------------------------------------------------------------
  async producciones(
    user: any,
    empresaId: number,
    campania: string,
  ): Promise<ProduccionesReporte> {
    const isAdmin = esAdmin(user);
    const userEmpresas = empresasDelUsuario(user);
    if (!isAdmin && !userEmpresas.includes(empresaId)) {
      throw new ForbiddenException(
        "No tiene permisos para consultar este productor",
      );
    }

    const campanias = await this.campaniaRepo.find({
      where: { campania, activo: true },
      relations: {
        lote: { campo: true },
        cultivo: true,
        labores: true,
        insumos: true,
        costos: true,
      },
    });

    const delProductor = campanias.filter(
      (c) => c.lote?.idEmpresa === empresaId,
    );

    const dolarInsumo = await this.obtenerDolarVenta();

    const lotes = new Map<number, ProduccionLote>();
    const producciones: ProduccionCandidata[] = [];

    for (const c of delProductor) {
      lotes.set(c.idLote, {
        id: c.idLote,
        descripcion: c.lote?.descripcion ?? null,
        campoNombre: c.lote?.campo?.nombre ?? null,
      });
      const m = this.margenDe(c, dolarInsumo);
      producciones.push({
        id: c.id,
        idLote: c.idLote,
        loteDescripcion: c.lote?.descripcion || `Lote #${c.idLote}`,
        campoNombre: c.lote?.campo?.nombre ?? null,
        idCultivo: c.idCultivo,
        cultivoNombre: c.cultivo?.nombre || `Cultivo #${c.idCultivo}`,
        tipoCosecha: (c.cultivo?.tipoCosecha as TipoCosecha | null) ?? null,
        supSembrada: m.supSembrada,
        margenBrutoSAlquilerLote: m.margenBrutoSAlquilerLote,
        produccionQq: num(c.prodNetaTotalQq),
        precioXQq: num(c.precioXQq),
      });
    }

    producciones.sort((a, b) =>
      a.loteDescripcion.localeCompare(b.loteDescripcion, "es"),
    );
    const lotesArray = Array.from(lotes.entries())
      .map(([, lote]) => lote)
      .sort((a, b) =>
        (a.descripcion || "").localeCompare(b.descripcion || "", "es"),
      );

    return { lotes: lotesArray, producciones };
  }

  // ---------------------------------------------------------------------------
  // Cálculo
  // ---------------------------------------------------------------------------
  private async computar(id: number, user: any): Promise<ReporteCalculado> {
    const reporte = await this.reporteOrThrow(id, user);
    const empresa = await this.empresaRepo.findOne({
      where: { id: reporte.idEmpresa },
    });
    const filas = await this.filaRepo.find({
      where: { idReporte: id },
      relations: {
        lote: { campo: true },
        produccion: {
          cultivo: true,
          lote: { campo: true },
          labores: true,
          insumos: true,
          costos: true,
        },
        produccionFina: {
          cultivo: true,
          lote: { campo: true },
          labores: true,
          insumos: true,
          costos: true,
        },
        produccionGruesa: {
          cultivo: true,
          lote: { campo: true },
          labores: true,
          insumos: true,
          costos: true,
        },
      },
      order: { id: "ASC" },
    });
    return this.calcularDesde(
      reporte,
      empresa?.nombre || `Productor #${reporte.idEmpresa}`,
      filas,
    );
  }

  private async precioSojaPizarraQq(): Promise<number | null> {
    try {
      const mapa = await this.pizarra.getMapaPrecios();
      const so = mapa.get("soja");
      return so?.precioArs != null && so.precioArs > 0
        ? so.precioArs / 10
        : null;
    } catch {
      return null;
    }
  }

  private async resolverPrecioSoja(
    reporte: Reporte,
    primerGruesaPrecio: number | null,
  ): Promise<number | null> {
    if (reporte.precioSojaQq != null) return Number(reporte.precioSojaQq);
    const dePizarra = await this.precioSojaPizarraQq();
    const valor = dePizarra ?? primerGruesaPrecio;
    if (valor != null && valor > 0) {
      reporte.precioSojaQq = valor;
      await this.reporteRepo.save(reporte);
    }
    return valor;
  }

  /** Refresca el precio Soja desde la pizarra (si hay) y devuelve el reporte calculado. */
  async refrescarPrecioSoja(user: any, id: number): Promise<ReporteCalculado> {
    const reporte = await this.reporteOrThrow(id, user);
    if (reporte.tipo !== "resumen_campania") {
      throw new BadRequestException(
        "El precio Soja solo aplica a reportes de resumen de campaña",
      );
    }
    const dePizarra = await this.precioSojaPizarraQq();
    if (dePizarra != null) {
      reporte.precioSojaQq = dePizarra;
      await this.reporteRepo.save(reporte);
    }
    return this.computar(id, user);
  }

  async updatePrecioSoja(
    user: any,
    id: number,
    dto: { precioSojaQq?: number },
  ): Promise<ReporteCalculado> {
    const reporte = await this.reporteOrThrow(id, user);
    if (reporte.tipo !== "resumen_campania") {
      throw new BadRequestException(
        "El precio Soja solo aplica a reportes de resumen de campaña",
      );
    }
    const v = dto.precioSojaQq;
    if (v == null || !Number.isFinite(v) || v <= 0) {
      throw new BadRequestException("El precio Soja debe ser mayor a 0");
    }
    reporte.precioSojaQq = v;
    await this.reporteRepo.save(reporte);
    return this.computar(id, user);
  }

  private async calcularDesde(
    reporte: Reporte,
    empresaNombre: string,
    filas: ReporteFila[],
  ): Promise<ReporteCalculado> {
    if (reporte.tipo === "resumen_campania") {
      const dolarInsumo = await this.obtenerDolarVenta();
      const computadas: ResumenFilaCalculada[] = [];
      let superficieTotal = 0;
      let margenTotal = 0;
      let precioGruesaRef: number | null = null;

      for (const f of filas) {
        const mFina = this.margenDe(f.produccionFina, dolarInsumo);
        const mGruesa = this.margenDe(f.produccionGruesa, dolarInsumo);

        const superficie = mFina?.supSembrada ?? mGruesa?.supSembrada ?? 0;
        const margenLote =
          (mFina?.margenBrutoSAlquilerLote ?? 0) +
          (mGruesa?.margenBrutoSAlquilerLote ?? 0);

        superficieTotal += superficie;
        margenTotal += margenLote;
        if (precioGruesaRef === null && mGruesa?.precioXQq != null)
          precioGruesaRef = mGruesa.precioXQq;

        computadas.push({
          id: f.id,
          idLote: f.idLote,
          loteNombre:
            f.lote?.descripcion ||
            f.produccionFina?.lote?.descripcion ||
            f.produccionGruesa?.lote?.descripcion ||
            `Lote #${f.idLote}`,
          campoNombre:
            f.lote?.campo?.nombre ??
            f.produccionFina?.lote?.campo?.nombre ??
            f.produccionGruesa?.lote?.campo?.nombre ??
            null,
          idProduccionFina: f.idProduccionFina,
          cultivoFinaNombre: f.produccionFina?.cultivo?.nombre ?? null,
          idProduccionGruesa: f.idProduccionGruesa,
          cultivoGruesaNombre: f.produccionGruesa?.cultivo?.nombre ?? null,
          margenBrutoHa: superficie > 0 ? margenLote / superficie : null,
          superficie: superficie || null,
          margenBrutoLote: margenLote || null,
        });
      }

      const margenBrutoMedioHa =
        superficieTotal > 0 ? margenTotal / superficieTotal : 0;

      // EQ Soja: margen medio / precio Soja. El precio fijado en el reporte
      // manda; si no hay, se fija por primera vez con la pizarra (o la
      // primera gruesa con precio como fallback) y se persiste.
      const precioSojaQq = await this.resolverPrecioSoja(
        reporte,
        precioGruesaRef,
      );
      const pizarraSojaQq = await this.precioSojaPizarraQq();

      return {
        id: reporte.id,
        idEmpresa: reporte.idEmpresa,
        empresaNombre,
        campania: reporte.campania,
        tipo: reporte.tipo,
        tipoCosecha: null,
        asesoramientoPorcentaje: null,
        aplicaIva: false,
        precioSojaQq,
        filas: computadas,
        totales: {
          superficieTotal: round2(superficieTotal),
          margenBrutoTotal: round2(margenTotal),
          margenBrutoMedioHa: round2(margenBrutoMedioHa),
          eqSoja:
            precioSojaQq && precioSojaQq > 0
              ? round2(margenBrutoMedioHa / precioSojaQq)
              : null,
          pizarraSojaQq,
        },
      };
    }

    // detalle_asesoramiento
    const computadas: DetalleFilaCalculada[] = [];
    let totalSinIva = 0;

    for (const f of filas) {
      const pct =
        f.porcentajeAsesoramiento != null
          ? num(f.porcentajeAsesoramiento)
          : num(reporte.asesoramientoPorcentaje);
      const produccionQq = f.produccion
        ? num(f.produccion.prodNetaTotalQq)
        : null;
      const precioQq = f.produccion ? num(f.produccion.precioXQq) : null;
      const total =
        produccionQq != null && precioQq != null
          ? produccionQq * precioQq * pct
          : null;
      if (total != null) totalSinIva += total;

      computadas.push({
        id: f.id,
        idLote: f.idLote,
        loteNombre:
          f.lote?.descripcion ||
          f.produccion?.lote?.descripcion ||
          `Lote #${f.idLote}`,
        campoNombre:
          f.lote?.campo?.nombre ?? f.produccion?.lote?.campo?.nombre ?? null,
        idProduccion: f.idProduccion,
        cultivoNombre:
          f.produccion?.cultivo?.nombre ||
          `Cultivo #${f.produccion?.idCultivo}`,
        produccionQq,
        precioQq,
        porcentajeAsesoramiento: pct,
        totalAsesoramiento: total != null ? round2(total) : null,
      });
    }

    const aplicaIva = !!reporte.aplicaIva;
    const iva = aplicaIva ? totalSinIva * IVA_PCT : 0;

    return {
      id: reporte.id,
      idEmpresa: reporte.idEmpresa,
      empresaNombre,
      campania: reporte.campania,
      tipo: reporte.tipo,
      tipoCosecha: reporte.tipoCosecha,
      asesoramientoPorcentaje: num(reporte.asesoramientoPorcentaje) || null,
      aplicaIva,
      precioSojaQq: null,
      filas: computadas,
      totales: {
        totalSinIva: round2(totalSinIva),
        iva: round2(iva),
        totalConIva: round2(totalSinIva + iva),
        aplicaIva,
      },
    };
  }

  private margenDe(
    c: Campania | null,
    dolarInsumo = 1,
  ): {
    margenBrutoSAlquilerLote: number;
    supSembrada: number;
    precioXQq: number;
  } | null {
    if (!c) return null;
    const r = calcularResultados(
      {
        supSembrada: num(c.supSembrada),
        supCosechada: num(c.supCosechada),
        prodNetaTotalQq: num(c.prodNetaTotalQq),
        precioXQq: num(c.precioXQq),
        comercializacionPct: num(c.comercializacionPct),
        cosechaXHa: num(c.cosechaXHa),
        alquilerQqHa: num(c.alquilerQqHa),
        labores: c.labores || [],
        insumos: c.insumos || [],
        costos: c.costos || [],
      },
      dolarInsumo,
    );
    return {
      margenBrutoSAlquilerLote: r.margenBrutoSAlquilerLote,
      supSembrada: num(c.supSembrada),
      precioXQq: num(c.precioXQq),
    };
  }

  /** Dólar venta para convertir los costos de insumos (USD) a pesos. */
  private async obtenerDolarVenta(): Promise<number> {
    try {
      const { venta } = await this.cotizaciones.getDolarBNA();
      return Number.isFinite(venta) && venta > 0 ? venta : 1;
    } catch {
      return 1;
    }
  }

  // ---------------------------------------------------------------------------
  // Validación
  // ---------------------------------------------------------------------------
  private async validarYNormalizar(
    dto: CreateReporteDto,
    user: any,
  ): Promise<{ reporte: Reporte }> {
    const isAdmin = esAdmin(user);
    const userEmpresas = empresasDelUsuario(user);

    if (!isAdmin && !userEmpresas.includes(dto.idEmpresa)) {
      throw new ForbiddenException(
        "No tiene permisos para generar reportes para este productor",
      );
    }
    const empresa = await this.empresaRepo.findOne({
      where: { id: dto.idEmpresa, activo: true },
    });
    if (!empresa)
      throw new BadRequestException("El productor indicado no existe");

    if (dto.filas.length === 0) {
      throw new BadRequestException("Debe agregar al menos un lote al reporte");
    }

    if (dto.tipo === "detalle_asesoramiento" && !dto.tipoCosecha) {
      throw new BadRequestException("Debe indicar el tipo de cosecha");
    }

    for (const f of dto.filas) {
      const lote = await this.loteRepo.findOne({ where: { id: f.idLote } });
      if (!lote) throw new BadRequestException(`El lote ${f.idLote} no existe`);
      if (lote.idEmpresa !== dto.idEmpresa) {
        throw new BadRequestException(
          `El lote ${lote.descripcion || lote.id} no pertenece al productor seleccionado`,
        );
      }

      if (dto.tipo === "resumen_campania") {
        if (f.idProduccionFina != null) {
          await this.validarProduccion(
            f.idProduccionFina,
            "fina",
            dto,
            f.idLote,
          );
        }
        if (f.idProduccionGruesa != null) {
          await this.validarProduccion(
            f.idProduccionGruesa,
            "gruesa",
            dto,
            f.idLote,
          );
        }
        if (f.idProduccionFina == null && f.idProduccionGruesa == null) {
          throw new BadRequestException(
            "Cada lote debe tener al menos una producción (fina o gruesa)",
          );
        }
      } else {
        if (f.idProduccion == null)
          throw new BadRequestException("Cada lote debe tener una producción");
        await this.validarProduccion(
          f.idProduccion,
          dto.tipoCosecha!,
          dto,
          f.idLote,
        );
      }
    }

    return {
      reporte: this.reporteRepo.create({
        idEmpresa: dto.idEmpresa,
        campania: dto.campania,
        tipo: dto.tipo,
        tipoCosecha: dto.tipoCosecha ?? null,
        asesoramientoPorcentaje: dto.asesoramientoPorcentaje ?? null,
        aplicaIva: dto.aplicaIva ?? false,
        activo: true,
      }),
    };
  }

  private async validarProduccion(
    idProduccion: number,
    tipoCosecha: TipoCosecha,
    dto: CreateReporteDto,
    idLote: number,
  ) {
    const campania = await this.campaniaRepo.findOne({
      where: { id: idProduccion },
      relations: ["lote", "cultivo"],
    });
    if (!campania)
      throw new BadRequestException(`La producción ${idProduccion} no existe`);
    if (!campania.activo)
      throw new BadRequestException(
        `La producción ${idProduccion} no está activa`,
      );
    if (campania.campania !== dto.campania) {
      throw new BadRequestException(
        "La producción no corresponde a la campaña seleccionada",
      );
    }
    if (campania.idLote !== idLote) {
      throw new BadRequestException(
        "La producción no corresponde al lote seleccionado",
      );
    }
    if (campania.lote?.idEmpresa !== dto.idEmpresa) {
      throw new BadRequestException(
        "La producción no pertenece al productor seleccionado",
      );
    }
    if (campania.cultivo?.tipoCosecha !== tipoCosecha) {
      throw new BadRequestException(
        `La producción no corresponde a un cultivo de tipo ${tipoCosecha === "fina" ? "fina" : "gruesa"}`,
      );
    }
  }

  private filaDesdeDto(f: ReporteFilaDto): ReporteFila {
    return this.filaRepo.create({
      idLote: f.idLote,
      idProduccion: f.idProduccion ?? null,
      idProduccionFina: f.idProduccionFina ?? null,
      idProduccionGruesa: f.idProduccionGruesa ?? null,
      porcentajeAsesoramiento: f.porcentajeAsesoramiento ?? null,
    });
  }

  private async reporteOrThrow(id: number, user: any): Promise<Reporte> {
    const reporte = await this.reporteRepo.findOne({
      where: { id, activo: true },
    });
    if (!reporte) throw new NotFoundException("Reporte no encontrado");

    if (
      !esAdmin(user) &&
      !empresasDelUsuario(user).includes(reporte.idEmpresa)
    ) {
      throw new ForbiddenException(
        "No tiene permisos para acceder a este reporte",
      );
    }
    return reporte;
  }
}
