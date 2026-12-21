import { Injectable, NotFoundException } from "@nestjs/common";
import { BadRequestException } from "@nestjs/common";
import { ForbiddenException } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, QueryFailedError, Repository } from "typeorm";
import { Campania } from "../entities/campania.entity";
import { CampaniaLabor } from "../entities/campania-labor.entity";
import { CampaniaInsumo } from "../entities/campania-insumo.entity";
import { CampaniaCosto } from "../entities/campania-costo.entity";
import { Lote } from "../entities/lote.entity";
import { Labor } from "../entities/labor.entity";
import { Insumo } from "../entities/insumo.entity";
import { Costo } from "../entities/costo.entity";
import { Cultivo } from "../entities/cultivo.entity";
import { Variedad } from "../entities/variedad.entity";
import { Aseguradora } from "../entities/aseguradora.entity";
import { CotizacionesService } from "../cotizaciones/cotizaciones.service";
import { ReportesService } from "../reportes/reportes.service";
import { CreateCampaniaDto } from "./dto/create-campania.dto";
import { UpdateCampaniaDto } from "./dto/update-campania.dto";
import {
  CreateCampaniaDetalleCostoDto,
  CreateCampaniaDetalleInsumoDto,
  CreateCampaniaDetalleLaborDto,
} from "./dto/create-detalle.dto";
import {
  UpdateCampaniaDetalleCostoDto,
  UpdateCampaniaDetalleInsumoDto,
  UpdateCampaniaDetalleLaborDto,
} from "./dto/update-detalle.dto";
import { Roles, tieneRolAsesor } from "../constantes";
import {
  calcularResultados,
  estadoProduccion,
  type EstadoProduccion,
  type ResultadosCampania,
} from "./campanias.calculos";
import { NotificacionesService } from "../notificaciones/notificaciones.service";
import { asesoraAlgunaEmpresa, puedeUsarItemAsesorEn } from "../utils/alcance";
import { FirestoreCacheService } from "../cache/firestore-cache.service";

export interface CampaniaTotales extends ResultadosCampania {
  supSembrada: number;
  supCosechada: number;
}

export interface CampaniaListItem {
  id: number;
  campania: string;
  idLote: number;
  idCultivo: number;
  idVariedad: number | null;
  numEmpresa: number;
  numAnio: number;
  numSeq: number;
  lote?: Lote | null;
  cultivo?: Cultivo | null;
  variedad?: Variedad | null;
  /** Fecha de siembra efectiva (labor o manual). */
  fechaSiembra: string | null;
  /** Estado fenológico (ver estadoProduccion). */
  estado: EstadoProduccion;
  totales: CampaniaTotales;
}

export interface FindCampaniasFilters {
  currentEmpresaId?: number;
  empresaIds?: number[];
  campanias?: string[];
  idCampo?: number[];
  idLote?: number[];
  idCultivo?: number[];
  idVariedad?: number[];
  /** true = con empresa de seguros asignada, false = sin asignar. */
  tieneSeguro?: boolean;
  /** Estados fenológicos (ver estadoProduccion). */
  estados?: string[];
}

@Injectable()
export class CampaniasService {
  constructor(
    @InjectRepository(Campania) private campaniaRepo: Repository<Campania>,
    @InjectRepository(CampaniaLabor)
    private campaniaLaborRepo: Repository<CampaniaLabor>,
    @InjectRepository(CampaniaInsumo)
    private campaniaInsumoRepo: Repository<CampaniaInsumo>,
    @InjectRepository(CampaniaCosto)
    private campaniaCostoRepo: Repository<CampaniaCosto>,
    @InjectRepository(Lote) private loteRepo: Repository<Lote>,
    @InjectRepository(Labor) private laborRepo: Repository<Labor>,
    @InjectRepository(Insumo) private insumoRepo: Repository<Insumo>,
    @InjectRepository(Costo) private costoRepo: Repository<Costo>,
    @InjectRepository(Cultivo) private cultivoRepo: Repository<Cultivo>,
    @InjectRepository(Variedad) private variedadRepo: Repository<Variedad>,
    @InjectRepository(Aseguradora)
    private aseguradoraRepo: Repository<Aseguradora>,
    private notificaciones: NotificacionesService,
    private cache: FirestoreCacheService,
    private cotizaciones: CotizacionesService,
    private reportes: ReportesService,
  ) {}

  // ---------------------------------------------------------------------------
  // Listado (dashboard)
  // ---------------------------------------------------------------------------
  /**
   * Lista campañas según el scope del usuario.
   *
   *  - sys-admin: ve todas. Si llega `currentEmpresaId` filtra a esa empresa.
   *  - asesor / productor: ve solo campañas de lotes cuyas empresas estén
   *    en su `idEmpresas`. Si llega `currentEmpresaId` y está en su scope,
   *    filtra a esa.
   *
   * Devuelve cabeceras con `lote`, `cultivo` y `variedad` eager para que la
   * grilla pueda mostrar nombre sin un segundo fetch. Los detalles (labores /
   * insumos / costos) NO se incluyen en el listado.
   */
  async findAll(user: any, filters: FindCampaniasFilters = {}) {
    const isAdmin = user.roles?.includes(Roles.SYS_ADMIN);
    const userEmpresas: number[] = (user.idEmpresas || []).map((e: any) =>
      Number(e),
    );

    const qb = this.campaniaRepo
      .createQueryBuilder("c")
      .leftJoinAndSelect("c.lote", "lote")
      .leftJoinAndSelect("lote.campo", "campo")
      .leftJoinAndSelect("c.cultivo", "cultivo")
      .leftJoinAndSelect("c.variedad", "variedad");

    if (filters.empresaIds && filters.empresaIds.length > 0) {
      // Filtro multiselect de productores. Para no-admins se respeta su scope.
      const ids = isAdmin
        ? filters.empresaIds
        : filters.empresaIds.filter((id) => userEmpresas.includes(id));
      if (ids.length === 0) return [];
      qb.andWhere("lote.id_empresa IN (:...ids)", { ids });
    } else if (filters.currentEmpresaId) {
      const id = Number(filters.currentEmpresaId);
      if (!isAdmin && !userEmpresas.includes(id)) return [];
      qb.andWhere("lote.id_empresa = :empresaId", { empresaId: id });
    } else if (!isAdmin) {
      if (userEmpresas.length === 0) return [];
      qb.andWhere("lote.id_empresa IN (:...ids)", { ids: userEmpresas });
    }

    if (filters.campanias && filters.campanias.length > 0) {
      qb.andWhere("c.campania IN (:...campanias)", {
        campanias: filters.campanias,
      });
    }
    if (filters.idCampo && filters.idCampo.length > 0) {
      const sinCampo = filters.idCampo.includes(0);
      const campos = filters.idCampo.filter((n) => n !== 0);
      if (campos.length === 0) {
        qb.andWhere("lote.id_campo IS NULL");
      } else if (sinCampo) {
        qb.andWhere(
          "(lote.id_campo IN (:...campos) OR lote.id_campo IS NULL)",
          { campos },
        );
      } else {
        qb.andWhere("lote.id_campo IN (:...campos)", { campos });
      }
    }
    if (filters.idLote && filters.idLote.length > 0) {
      qb.andWhere("c.id_lote IN (:...idLote)", { idLote: filters.idLote });
    }
    if (filters.idCultivo && filters.idCultivo.length > 0) {
      qb.andWhere("c.id_cultivo IN (:...idCultivo)", {
        idCultivo: filters.idCultivo,
      });
    }
    if (filters.idVariedad && filters.idVariedad.length > 0) {
      qb.andWhere("c.id_variedad IN (:...idVariedad)", {
        idVariedad: filters.idVariedad,
      });
    }
    if (filters.tieneSeguro === true) {
      qb.andWhere("c.id_aseguradora IS NOT NULL");
    } else if (filters.tieneSeguro === false) {
      qb.andWhere("c.id_aseguradora IS NULL");
    }

    qb.orderBy("c.campania", "DESC").addOrderBy("c.id", "DESC");
    const cabeceras = await qb.getMany();
    if (cabeceras.length === 0) return [];

    // Cargamos los detalles (labores / insumos / costos) en bloque para
    // calcular los totales del dashboard en una sola pasada. Las labores
    // traen su tipo para resolver la fecha de siembra (estado).
    const ids = cabeceras.map((c) => c.id);
    const [labores, insumos, costos] = await Promise.all([
      this.campaniaLaborRepo.find({
        where: { idCampania: In(ids) },
        relations: { labor: true },
      }),
      this.campaniaInsumoRepo.find({ where: { idCampania: In(ids) } }),
      this.campaniaCostoRepo.find({ where: { idCampania: In(ids) } }),
    ]);

    const lMap = new Map<number, CampaniaLabor[]>();
    const iMap = new Map<number, CampaniaInsumo[]>();
    const cMap = new Map<number, CampaniaCosto[]>();
    for (const l of labores) {
      const arr = lMap.get(l.idCampania) ?? [];
      arr.push(l);
      lMap.set(l.idCampania, arr);
    }
    for (const i of insumos) {
      const arr = iMap.get(i.idCampania) ?? [];
      arr.push(i);
      iMap.set(i.idCampania, arr);
    }
    for (const c of costos) {
      const arr = cMap.get(c.idCampania) ?? [];
      arr.push(c);
      cMap.set(c.idCampania, arr);
    }

    // Los costos de insumos se guardan en USD: se convierten a pesos con el
    // dólar venta, igual que en el detalle (si falla, 1 = sin conversión).
    const dolarInsumo = await this.obtenerDolarVenta();

    const estadosValidos: EstadoProduccion[] = [
      "pre-siembra",
      "vegetativo",
      "floracion",
      "cosechado",
    ];
    const estadosFiltro = (filters.estados ?? []).filter(
      (e): e is EstadoProduccion => (estadosValidos as string[]).includes(e),
    );

    const items = cabeceras.map((c) => {
      const supSembrada = c.supSembrada != null ? Number(c.supSembrada) : 0;
      const supCosechada = c.supCosechada != null ? Number(c.supCosechada) : 0;
      const laboresCampania = lMap.get(c.id) ?? [];
      const { fecha: fechaSiembra } = this.resolverFechaSiembra(
        laboresCampania,
        c.fechaSiembra,
      );
      const estado = estadoProduccion(fechaSiembra, c.supCosechada);
      const r = calcularResultados(
        {
          supSembrada,
          supCosechada,
          prodNetaTotalQq:
            c.prodNetaTotalQq != null ? Number(c.prodNetaTotalQq) : 0,
          precioXQq: c.precioXQq != null ? Number(c.precioXQq) : 0,
          comercializacionPct:
            c.comercializacionPct != null ? Number(c.comercializacionPct) : 0,
          cosechaXHa: c.cosechaXHa != null ? Number(c.cosechaXHa) : 0,
          alquilerQqHa: c.alquilerQqHa != null ? Number(c.alquilerQqHa) : 0,
          alquilerPrecioXQq:
            c.alquilerPrecioXQq != null ? Number(c.alquilerPrecioXQq) : null,
          labores: laboresCampania,
          insumos: iMap.get(c.id) ?? [],
          costos: cMap.get(c.id) ?? [],
        },
        dolarInsumo,
      );
      return {
        id: c.id,
        campania: c.campania,
        idLote: c.idLote,
        idCultivo: c.idCultivo,
        idVariedad: c.idVariedad,
        numEmpresa: c.numEmpresa,
        numAnio: c.numAnio,
        numSeq: c.numSeq,
        lote: c.lote,
        cultivo: c.cultivo,
        variedad: c.variedad,
        fechaSiembra,
        estado,
        totales: { ...r, supSembrada, supCosechada },
      };
    });
    return estadosFiltro.length > 0
      ? items.filter((i) => estadosFiltro.includes(i.estado))
      : items;
  }

  // ---------------------------------------------------------------------------
  // Detalle
  // ---------------------------------------------------------------------------
  async findOne(id: number, user: any) {
    const campania = await this.campaniaRepo.findOne({
      where: { id },
      relations: {
        lote: { campo: true },
        cultivo: true,
        variedad: true,
        aseguradora: true,
      },
    });
    if (!campania) throw new NotFoundException("Campaña no encontrada");

    await this.assertCampaniaAcceso(campania, user, "ver");

    // Labores e insumos: primero los originados por una prescripción (id asc)
    // y al final los que no tienen. En Postgres el ASC ordena NULL last por
    // defecto, así que idPrescripcion ASC ya cumple ese criterio.
    const [labores, insumos, costos] = await Promise.all([
      this.campaniaLaborRepo.find({
        where: { idCampania: id },
        relations: ["labor"],
        order: { idPrescripcion: "ASC", fecha: "ASC", id: "ASC" },
      }),
      this.campaniaInsumoRepo.find({
        where: { idCampania: id },
        relations: ["insumo"],
        order: { idPrescripcion: "ASC", id: "ASC" },
      }),
      this.campaniaCostoRepo.find({
        where: { idCampania: id },
        relations: ["costo"],
        order: { id: "ASC" },
      }),
    ]);

    const { fecha, origen } = this.resolverFechaSiembra(
      labores,
      campania.fechaSiembra,
    );
    return {
      ...campania,
      fechaSiembra: fecha,
      // Manual crudo: la UI lo conserva como valor editable y muestra la
      // efectiva (labor o manual) de forma optimista. El estado usa la fecha
      // efectiva.
      fechaSiembraManual: campania.fechaSiembra,
      fechaSiembraOrigen: origen,
      estado: estadoProduccion(fecha, campania.supCosechada),
      labores,
      insumos,
      costos,
    };
  }

  // ---------------------------------------------------------------------------
  // Crear / actualizar / eliminar cabecera
  // ---------------------------------------------------------------------------
  async create(dto: CreateCampaniaDto, user: any, currentEmpresaId?: number) {
    const lote = await this.loteRepo.findOne({ where: { id: dto.idLote } });
    if (!lote) throw new BadRequestException("El lote indicado no existe");
    // Si el FE envió el productor destino (selector de la vista), se valida
    // contra ese; si no, contra la empresa actual del header.
    await this.assertLoteAcceso(
      lote,
      user,
      "crear campañas en",
      dto.idEmpresa ?? currentEmpresaId,
    );

    await this.assertCultivo(dto.idCultivo, user);
    if (dto.idVariedad)
      await this.assertVariedad(dto.idVariedad, dto.idCultivo, user);
    if (dto.idAseguradora != null)
      await this.assertAseguradora(dto.idAseguradora);

    await this.assertProduccionUnica(dto.idLote, dto.campania, dto.idCultivo);

    // Número E-AA-N: ámbito productor (empresa del lote) + año de creación
    // en 2 dígitos. Se asigna en transacción con lock por (empresa, año);
    // es inmutable.
    const numEmpresa = lote.idEmpresa;
    const numAnio = new Date().getFullYear() % 100;
    const saved = await this.campaniaRepo.manager.transaction(
      async (manager) => {
        await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
          `camp-num-${numEmpresa}-${numAnio}`,
        ]);
        const rows: { max: string | null }[] = await manager.query(
          `SELECT MAX(num_seq) AS max FROM campania
           WHERE num_empresa = $1 AND num_anio = $2`,
          [numEmpresa, numAnio],
        );
        const numSeq = (rows[0]?.max != null ? Number(rows[0].max) : 0) + 1;
        const repo = manager.getRepository(Campania);
        const campania = repo.create({
          campania: dto.campania,
          idLote: dto.idLote,
          idCultivo: dto.idCultivo,
          idVariedad: dto.idVariedad ?? null,
          supSembrada: dto.supSembrada ?? null,
          supCosechada: dto.supCosechada ?? null,
          prodNetaTotalQq: dto.prodNetaTotalQq ?? null,
          precioXQq: dto.precioXQq ?? null,
          alquilerQqHa: dto.alquilerQqHa ?? null,
          alquilerPrecioXQq: dto.alquilerPrecioXQq ?? null,
          fechaSiembra: dto.fechaSiembra ?? null,
          idAseguradora: dto.idAseguradora ?? null,
          qqAsegurados: dto.qqAsegurados ?? null,
          seguroTipo: dto.seguroTipo ?? null,
          seguroValor: dto.seguroValor ?? null,
          idImporteSeguro: dto.idImporteSeguro ?? null,
          comercializacionPct: dto.comercializacionPct ?? null,
          cosechaXHa: dto.cosechaXHa ?? null,
          numEmpresa,
          numAnio,
          numSeq,
          activo: true,
        });
        try {
          return await repo.save(campania);
        } catch (e) {
          this.throwProduccionDuplicada(e);
        }
      },
    );
    await this.notificarNuevaProduccion(saved, lote, user);
    await this.incluirEnResumenSiPasoACosechado(saved, user, false);
    return saved;
  }

  async update(id: number, dto: UpdateCampaniaDto, user: any) {
    const campania = await this.campaniaRepo.findOne({ where: { id } });
    if (!campania) throw new NotFoundException("Campaña no encontrada");
    const eraCosechado =
      estadoProduccion(campania.fechaSiembra, campania.supCosechada) ===
      "cosechado";
    await this.assertCampaniaAcceso(campania, user, "editar");

    if (dto.idLote && dto.idLote !== campania.idLote) {
      const lote = await this.loteRepo.findOne({ where: { id: dto.idLote } });
      if (!lote) throw new BadRequestException("El lote indicado no existe");
      await this.assertLoteAcceso(lote, user, "mover la campaña a");
    }

    if (dto.idCultivo && dto.idCultivo !== campania.idCultivo) {
      await this.assertCultivo(dto.idCultivo, user);
    }

    const variedadId =
      dto.idVariedad !== undefined ? dto.idVariedad : campania.idVariedad;
    const cultivoId = dto.idCultivo ?? campania.idCultivo;
    if (variedadId) await this.assertVariedad(variedadId, cultivoId, user);
    if (dto.idAseguradora != null)
      await this.assertAseguradora(dto.idAseguradora);

    // Con labor de siembra la fecha la define la labor y no es editable:
    // se ignora si llega en el PATCH (p. ej. guardado desfasado del detalle).
    if (dto.fechaSiembra !== undefined && (await this.tieneLaborSiembra(id))) {
      delete dto.fechaSiembra;
    }

    await this.assertProduccionUnica(
      dto.idLote ?? campania.idLote,
      dto.campania ?? campania.campania,
      cultivoId,
      id,
    );

    Object.assign(campania, dto);
    try {
      const saved = await this.campaniaRepo.save(campania);
      await this.incluirEnResumenSiPasoACosechado(saved, user, eraCosechado);
      return saved;
    } catch (e) {
      this.throwProduccionDuplicada(e);
    }
  }

  /**
   * Al pasar a cosechado: incluye la producción en el resumen de su
   * productor+campaña (creándolo si no existe). Post-commit y best-effort:
   * si falla, el guardado de la producción no se afecta.
   */
  private async incluirEnResumenSiPasoACosechado(
    campania: Campania,
    _user: any,
    eraCosechado: boolean,
  ) {
    try {
      const ahora = estadoProduccion(
        campania.fechaSiembra,
        campania.supCosechada,
      );
      if (eraCosechado || ahora !== "cosechado" || !campania.activo) return;
      const conRel = await this.campaniaRepo.findOne({
        where: { id: campania.id },
        relations: { lote: true, cultivo: true },
      });
      if (!conRel?.activo) return;
      try {
        await this.reportes.incluirEnResumenSiCorresponde(conRel);
      } catch (e) {
        console.warn("[campanias] No se pudo incluir en resumen:", e);
      }
      try {
        await this.reportes.incluirEnDetalleSiCorresponde(conRel);
      } catch (e) {
        console.warn("[campanias] No se pudo incluir en detalle:", e);
      }
    } catch (e) {
      // No debe romper el guardado de la producción.
      console.warn("[campanias] No se pudo incluir en reportes:", e);
    }
  }

  // ---------------------------------------------------------------------------
  // Seguros: planilla de granizo
  // ---------------------------------------------------------------------------
  private normalizarIdsSeguros(ids: unknown): number[] {
    const arr = Array.isArray(ids) ? ids : [];
    const unique = [
      ...new Set(
        arr.map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0),
      ),
    ];
    if (unique.length === 0) {
      throw new BadRequestException("No se indicaron producciones");
    }
    return unique;
  }

  /**
   * Matchea labores de siembra ("Siembra grano fino", "Siembra grano grueso",
   * etc.). Se excluye "resiembra", que no define la fecha de siembra.
   */
  private esLaborSiembra(nombre: unknown): boolean {
    const n = String(nombre ?? "").toLowerCase();
    return n.includes("siembra") && !n.includes("resiembra");
  }

  /**
   * Fecha de siembra efectiva: si hay labor de siembra se toma la más
   * temprana y la fecha deja de ser editable (origen labor); si no, vale la
   * fecha manual guardada en la producción (origen manual).
   */
  private resolverFechaSiembra(
    labores: Array<{
      id: number;
      fecha: string;
      labor?: { nombre?: string | null } | null;
    }>,
    manual: string | null,
  ): {
    fecha: string | null;
    origen: { fuente: "labor"; laborNombre: string } | { fuente: "manual" };
  } {
    const siembras = (labores || [])
      .filter((l) => this.esLaborSiembra(l.labor?.nombre))
      .sort((a, b) =>
        a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : a.id - b.id,
      );
    if (siembras.length > 0) {
      return {
        fecha: siembras[0].fecha,
        origen: {
          fuente: "labor",
          laborNombre: siembras[0].labor?.nombre ?? "siembra",
        },
      };
    }
    return { fecha: manual ?? null, origen: { fuente: "manual" } };
  }

  private async tieneLaborSiembra(campaniaId: number): Promise<boolean> {
    const count = await this.campaniaLaborRepo
      .createQueryBuilder("cl")
      .innerJoin("cl.labor", "l")
      .where("cl.id_campania = :id", { id: campaniaId })
      .andWhere("LOWER(l.nombre) LIKE '%siembra%'")
      .andWhere("LOWER(l.nombre) NOT LIKE '%resiembra%'")
      .getCount();
    return count > 0;
  }

  private async findSegurosCampanias(ids: number[], user: any, accion: string) {
    const campanias = await this.campaniaRepo.find({
      where: { id: In(ids) },
      relations: {
        lote: { campo: true, empresa: true },
        cultivo: true,
        variedad: true,
        aseguradora: true,
        labores: { labor: true },
      },
    });
    const encontradas = new Map(campanias.map((c) => [c.id, c]));
    const faltantes = ids.filter((id) => !encontradas.has(id));
    if (faltantes.length > 0) {
      throw new NotFoundException(
        `Producciones no encontradas: ${faltantes.join(", ")}`,
      );
    }
    for (const c of campanias) {
      await this.assertCampaniaAcceso(c, user, accion);
    }
    const ordenadas = [...campanias].sort(
      (a, b) => ids.indexOf(a.id) - ids.indexOf(b.id),
    );
    // Fecha efectiva + origen por producción (la de labor no es editable).
    for (const c of ordenadas) {
      const { fecha, origen } = this.resolverFechaSiembra(
        c.labores || [],
        c.fechaSiembra,
      );
      c.fechaSiembra = fecha;
      (c as { fechaSiembraOrigen?: unknown }).fechaSiembraOrigen = origen;
    }
    return ordenadas;
  }

  /**
   * Filas para el modal de seguros (con centroide del lote, fecha de siembra
   * y datos ya guardados de aseguradora/qq).
   */
  async getSegurosPlanilla(ids: unknown, user: any) {
    return this.findSegurosCampanias(
      this.normalizarIdsSeguros(ids),
      user,
      "ver",
    );
  }

  /**
   * Guarda datos de seguros en las producciones (aseguradora, qq y/o fechas
   * de siembra) y devuelve las campañas actualizadas. Semántica parcial: solo
   * se tocan los campos enviados; dentro de `qq`/`fechaSiembra` solo los ids
   * presentes (valor vacío = borrar). Así el modal puede guardar la fecha de
   * siembra sin obligar a elegir aseguradora ni descargar.
   */
  async guardarSegurosDatos(
    dto: {
      ids: unknown;
      qq?: Record<string, unknown>;
      fechaSiembra?: Record<string, unknown>;
      idVariedad?: Record<string, unknown>;
      aseguradoraId?: number;
    },
    user: any,
  ) {
    let aseguradora: Aseguradora | null = null;
    if (dto.aseguradoraId !== undefined && dto.aseguradoraId !== null) {
      aseguradora = await this.aseguradoraRepo.findOne({
        where: { id: Number(dto.aseguradoraId) },
      });
      if (!aseguradora) {
        throw new BadRequestException(
          "La empresa de seguros indicada no existe",
        );
      }
      if (!aseguradora.activo) {
        throw new BadRequestException(
          "La empresa de seguros está inactiva. Elegí una activa o activala desde Configuración.",
        );
      }
    }
    const ids = this.normalizarIdsSeguros(dto.ids);
    const campanias = await this.findSegurosCampanias(ids, user, "editar");

    for (const c of campanias) {
      const key = String(c.id);
      // Con labor de siembra la fecha la define la labor y no se puede pisar.
      const fechaBloqueada =
        this.resolverFechaSiembra(c.labores || [], null).origen.fuente ===
        "labor";
      if (dto.qq && Object.prototype.hasOwnProperty.call(dto.qq, key)) {
        const qqRaw = dto.qq[key];
        const qq =
          qqRaw === undefined || qqRaw === null || qqRaw === ""
            ? null
            : Number(qqRaw);
        if (qq !== null && (!Number.isFinite(qq) || qq < 0)) {
          throw new BadRequestException(
            `QQ a asegurar inválido para la producción #${c.id}`,
          );
        }
        c.qqAsegurados = qq;
      }
      if (
        !fechaBloqueada &&
        dto.fechaSiembra &&
        Object.prototype.hasOwnProperty.call(dto.fechaSiembra, key)
      ) {
        const fRaw = dto.fechaSiembra[key];
        if (fRaw === undefined || fRaw === null || fRaw === "") {
          c.fechaSiembra = null;
        } else {
          const f = String(fRaw);
          if (!/^\d{4}-\d{2}-\d{2}$/.test(f)) {
            throw new BadRequestException(
              `Fecha de siembra inválida para la producción #${c.id} (usá YYYY-MM-DD)`,
            );
          }
          c.fechaSiembra = f;
        }
      }
      if (
        dto.idVariedad &&
        Object.prototype.hasOwnProperty.call(dto.idVariedad, key)
      ) {
        const vRaw = dto.idVariedad[key];
        if (vRaw === undefined || vRaw === null || vRaw === "") {
          c.idVariedad = null;
          c.variedad = null;
        } else {
          const variedad = await this.variedadRepo.findOne({
            where: { id: Number(vRaw) },
          });
          if (!variedad || variedad.idCultivo !== c.idCultivo) {
            throw new BadRequestException(
              `Variedad inválida para la producción #${c.id} (no pertenece a su cultivo)`,
            );
          }
          c.idVariedad = variedad.id;
          c.variedad = variedad;
        }
      }
      if (aseguradora) {
        c.idAseguradora = aseguradora.id;
        c.aseguradora = aseguradora;
      }
      await this.campaniaRepo.save(c);
    }
    return { campanias, aseguradora };
  }

  private async obtenerCostoSeguroGlobal(): Promise<number> {
    const costo = await this.costoRepo.findOne({
      where: { nombre: "Seguro", idEmpresa: null, uidPropietario: null },
    });
    if (!costo) {
      throw new BadRequestException(
        'Falta el costo global "Seguro". Crealo en la pantalla de Costos antes de guardar el seguro.',
      );
    }
    return costo.id;
  }

  private calcularImporteSeguro(
    tipo: string,
    valor: number | null,
    campania: Campania,
    precioVentaQq: number | null,
  ): number {
    if (valor == null || valor === 0) return 0;
    if (tipo === "costo_ha") return valor;
    if (tipo === "prima") {
      const qq =
        campania.qqAsegurados != null ? Number(campania.qqAsegurados) : 0;
      if (!precioVentaQq || precioVentaQq <= 0) return 0;
      return qq * precioVentaQq * (valor / 100);
    }
    // kg_ha: kg/ha * precio $/qq con 100 kg por quintal (como pediste)
    if (!precioVentaQq || precioVentaQq <= 0) return 0;
    return (valor / 100) * precioVentaQq;
  }

  guardarSeguroProduccion(
    campania: Campania,
    tipo: string | null,
    valor: number | null,
  ) {
    const v = valor ?? null;
    campania.seguroTipo = tipo && v != null ? tipo : null;
    campania.seguroValor = v;
  }

  async guardarSeguro(
    campaniaId: number,
    dto: {
      tipo?: string | null;
      valor?: number | null;
      idAseguradora?: number | null;
      qqAsegurados?: number | null;
    },
    user: any,
  ) {
    const campania = await this.campaniaOrThrow(campaniaId, user);
    const tipo = dto.tipo ?? null;
    const valor = dto.valor ?? null;
    if (tipo != null && !["prima", "costo_ha", "kg_ha"].includes(tipo)) {
      throw new BadRequestException("Tipo de seguro inválido");
    }
    if (valor != null && (!Number.isFinite(valor) || valor < 0)) {
      throw new BadRequestException("Valor del seguro inválido");
    }
    if (dto.idAseguradora !== undefined && dto.idAseguradora !== null) {
      await this.assertAseguradora(Number(dto.idAseguradora));
      campania.idAseguradora = Number(dto.idAseguradora);
    }
    if (dto.qqAsegurados !== undefined) {
      const qq = dto.qqAsegurados == null ? null : Number(dto.qqAsegurados);
      if (qq !== null && (!Number.isFinite(qq) || qq < 0)) {
        throw new BadRequestException("QQ asegurados inválido");
      }
      campania.qqAsegurados = qq;
    }

    const precioVentaQq =
      campania.precioXQq != null && Number(campania.precioXQq) > 0
        ? Number(campania.precioXQq)
        : null;
    const importe = this.calcularImporteSeguro(
      tipo ?? "",
      valor,
      campania,
      precioVentaQq,
    );

    // Crear/actualizar la fila de costos varios "Seguro" (global).
    if (tipo != null && valor != null) {
      const idCostoSeguro = await this.obtenerCostoSeguroGlobal();
      let detalle =
        campania.idImporteSeguro != null
          ? await this.campaniaCostoRepo.findOne({
              where: { id: campania.idImporteSeguro, idCampania: campaniaId },
            })
          : null;
      if (!detalle) {
        detalle = this.campaniaCostoRepo.create({
          idCampania: campaniaId,
          idCosto: idCostoSeguro,
          unidadesHa: 1,
          costoUnidad: importe,
        });
        detalle = await this.campaniaCostoRepo.save(detalle);
      } else {
        detalle.idCosto = idCostoSeguro;
        detalle.unidadesHa = 1;
        detalle.costoUnidad = importe;
        detalle = await this.campaniaCostoRepo.save(detalle);
      }
      campania.idImporteSeguro = detalle.id;
    }

    this.guardarSeguroProduccion(campania, tipo, valor);
    await this.campaniaRepo.save(campania);
    const costos = await this.campaniaCostoRepo.find({
      where: { idCampania: campaniaId },
      order: { id: "ASC" },
    });
    return { campania, costos };
  }

  async actualizarSeguro(campaniaId: number, dto: any, user: any) {
    return this.guardarSeguro(campaniaId, dto, user);
  }

  async limpiarSeguro(campaniaId: number, user: any) {
    const campania = await this.campaniaOrThrow(campaniaId, user);
    if (campania.idImporteSeguro != null) {
      await this.campaniaCostoRepo.delete(campania.idImporteSeguro);
    }
    campania.seguroTipo = null;
    campania.seguroValor = null;
    campania.idImporteSeguro = null;
    await this.campaniaRepo.save(campania);
    const costos = await this.campaniaCostoRepo.find({
      where: { idCampania: campaniaId },
      order: { id: "ASC" },
    });
    return { campania, costos };
  }

  async remove(id: number, user: any) {
    const campania = await this.campaniaRepo.findOne({ where: { id } });
    if (!campania) throw new NotFoundException("Campaña no encontrada");
    await this.assertCampaniaAcceso(campania, user, "eliminar");

    campania.activo = false;
    return this.campaniaRepo.save(campania);
  }

  // ---------------------------------------------------------------------------
  // Detalles: LABORES
  // ---------------------------------------------------------------------------
  async addLabor(
    campaniaId: number,
    dto: CreateCampaniaDetalleLaborDto,
    user: any,
  ) {
    const campania = await this.campaniaOrThrow(campaniaId, user);
    await this.assertLaborEnScope(dto.idLabor, campania.lote.idEmpresa, user);

    const labor = this.campaniaLaborRepo.create({
      idCampania: campaniaId,
      idLabor: dto.idLabor,
      fecha: dto.fecha,
      superficieLaboreada: dto.superficieLaboreada,
      costoLaborHa: dto.costoLaborHa,
      observaciones: dto.observaciones ?? null,
    });
    return this.campaniaLaborRepo.save(labor);
  }

  async updateLabor(
    campaniaId: number,
    detalleId: number,
    dto: UpdateCampaniaDetalleLaborDto,
    user: any,
  ) {
    const campania = await this.campaniaOrThrow(campaniaId, user);
    const detalle = await this.campaniaLaborRepo.findOne({
      where: { id: detalleId, idCampania: campaniaId },
    });
    if (!detalle) throw new NotFoundException("Detalle de labor no encontrado");

    if (dto.idLabor && dto.idLabor !== detalle.idLabor) {
      await this.assertLaborEnScope(dto.idLabor, campania.lote.idEmpresa, user);
    }
    Object.assign(detalle, dto);
    return this.campaniaLaborRepo.save(detalle);
  }

  async removeLabor(campaniaId: number, detalleId: number, user: any) {
    await this.campaniaOrThrow(campaniaId, user);
    const detalle = await this.campaniaLaborRepo.findOne({
      where: { id: detalleId, idCampania: campaniaId },
    });
    if (!detalle) throw new NotFoundException("Detalle de labor no encontrado");
    await this.campaniaLaborRepo.delete(detalle.id);
    return { ok: true };
  }

  // ---------------------------------------------------------------------------
  // Detalles: INSUMOS
  // ---------------------------------------------------------------------------
  async addInsumo(
    campaniaId: number,
    dto: CreateCampaniaDetalleInsumoDto,
    user: any,
  ) {
    const campania = await this.campaniaOrThrow(campaniaId, user);
    await this.assertInsumoEnScope(dto.idInsumo, campania.lote.idEmpresa, user);

    const insumo = this.campaniaInsumoRepo.create({
      idCampania: campaniaId,
      idInsumo: dto.idInsumo,
      unidadesHa: dto.unidadesHa,
      costoUnidad: dto.costoUnidad,
      superficieAplicada: dto.superficieAplicada ?? 0,
    });
    return this.campaniaInsumoRepo.save(insumo);
  }

  async updateInsumo(
    campaniaId: number,
    detalleId: number,
    dto: UpdateCampaniaDetalleInsumoDto,
    user: any,
  ) {
    const campania = await this.campaniaOrThrow(campaniaId, user);
    const detalle = await this.campaniaInsumoRepo.findOne({
      where: { id: detalleId, idCampania: campaniaId },
    });
    if (!detalle)
      throw new NotFoundException("Detalle de insumo no encontrado");

    if (dto.idInsumo && dto.idInsumo !== detalle.idInsumo) {
      await this.assertInsumoEnScope(
        dto.idInsumo,
        campania.lote.idEmpresa,
        user,
      );
    }
    Object.assign(detalle, dto);
    return this.campaniaInsumoRepo.save(detalle);
  }

  async removeInsumo(campaniaId: number, detalleId: number, user: any) {
    await this.campaniaOrThrow(campaniaId, user);
    const detalle = await this.campaniaInsumoRepo.findOne({
      where: { id: detalleId, idCampania: campaniaId },
    });
    if (!detalle)
      throw new NotFoundException("Detalle de insumo no encontrado");
    await this.campaniaInsumoRepo.delete(detalle.id);
    return { ok: true };
  }

  // ---------------------------------------------------------------------------
  // Detalles: COSTOS VARIOS
  // ---------------------------------------------------------------------------
  async addCosto(
    campaniaId: number,
    dto: CreateCampaniaDetalleCostoDto,
    user: any,
  ) {
    const campania = await this.campaniaOrThrow(campaniaId, user);
    await this.assertCostoEnScope(dto.idCosto, campania.lote.idEmpresa, user);

    const costo = this.campaniaCostoRepo.create({
      idCampania: campaniaId,
      idCosto: dto.idCosto,
      unidadesHa: dto.unidadesHa,
      costoUnidad: dto.costoUnidad,
      observaciones: dto.observaciones ?? null,
    });
    return this.campaniaCostoRepo.save(costo);
  }

  async updateCosto(
    campaniaId: number,
    detalleId: number,
    dto: UpdateCampaniaDetalleCostoDto,
    user: any,
  ) {
    const campania = await this.campaniaOrThrow(campaniaId, user);
    const detalle = await this.campaniaCostoRepo.findOne({
      where: { id: detalleId, idCampania: campaniaId },
    });
    if (!detalle) throw new NotFoundException("Detalle de costo no encontrado");

    if (dto.idCosto && dto.idCosto !== detalle.idCosto) {
      await this.assertCostoEnScope(dto.idCosto, campania.lote.idEmpresa, user);
    }
    Object.assign(detalle, dto);
    return this.campaniaCostoRepo.save(detalle);
  }

  async removeCosto(campaniaId: number, detalleId: number, user: any) {
    await this.campaniaOrThrow(campaniaId, user);
    const detalle = await this.campaniaCostoRepo.findOne({
      where: { id: detalleId, idCampania: campaniaId },
    });
    if (!detalle) throw new NotFoundException("Detalle de costo no encontrado");
    await this.campaniaCostoRepo.delete(detalle.id);
    return { ok: true };
  }

  // ---------------------------------------------------------------------------
  // Notificaciones
  // ---------------------------------------------------------------------------
  /**
   * Cuando un asesor crea una producción para un lote cuyo
   * dueño (id_usuario) es otro usuario, le llega una notificación con el link
   * a la producción (campaña).
   */
  private async notificarNuevaProduccion(
    campania: Campania,
    lote: Lote,
    user: any,
  ) {
    const esAsesor = tieneRolAsesor(user.roles);
    if (!esAsesor) return;

    if (!lote.idUsuario || lote.idUsuario === user.id) return;

    const loteNombre = lote.descripcion?.trim() || `Lote #${lote.id}`;
    await this.notificaciones.crear({
      idUsuario: lote.idUsuario,
      tipo: "produccion",
      mensaje: `Nueva producción en ${loteNombre} (${campania.campania})`,
      idCampania: campania.id,
      idPrescripcion: null,
    });
  }

  // ---------------------------------------------------------------------------
  // Helpers de scope
  // ---------------------------------------------------------------------------
  private async assertProduccionUnica(
    idLote: number,
    campania: string,
    idCultivo: number,
    excludeId?: number,
  ) {
    const qb = this.campaniaRepo
      .createQueryBuilder("c")
      .where("c.id_lote = :idLote", { idLote })
      .andWhere("c.campania = :campania", { campania })
      .andWhere("c.id_cultivo = :idCultivo", { idCultivo })
      .andWhere("c.activo = true");
    if (excludeId !== undefined)
      qb.andWhere("c.id <> :excludeId", { excludeId });

    const existe = await qb.getOne();
    if (existe) {
      throw new BadRequestException(
        "Ya existe una producción con ese lote, campaña y cultivo",
      );
    }
  }

  private throwProduccionDuplicada(e: unknown): never {
    if (e instanceof QueryFailedError && (e as any).code === "23505") {
      throw new BadRequestException(
        "Ya existe una producción con ese lote, campaña y cultivo",
      );
    }
    throw e;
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

  private async campaniaOrThrow(campaniaId: number, user: any) {
    const campania = await this.campaniaRepo.findOne({
      where: { id: campaniaId },
      relations: ["lote"],
    });
    if (!campania) throw new NotFoundException("Campaña no encontrada");
    await this.assertCampaniaAcceso(campania, user, "modificar");
    return campania;
  }

  private async assertCampaniaAcceso(
    campania: Campania,
    user: any,
    accion: string,
  ) {
    const isAdmin = user.roles?.includes(Roles.SYS_ADMIN);
    const userEmpresas: number[] = (user.idEmpresas || []).map((e: any) =>
      Number(e),
    );

    if (isAdmin) return;

    const lote =
      campania.lote ??
      (await this.loteRepo.findOne({ where: { id: campania.idLote } }));
    if (!lote) throw new NotFoundException("Lote de la campaña no encontrado");
    if (!userEmpresas.includes(lote.idEmpresa)) {
      throw new ForbiddenException(
        `No tiene permisos para ${accion} esta campaña`,
      );
    }
  }

  private async assertLoteAcceso(
    lote: Lote,
    user: any,
    accion: string,
    currentEmpresaId?: number,
  ) {
    const isAdmin = user.roles?.includes(Roles.SYS_ADMIN);
    const userEmpresas: number[] = (user.idEmpresas || []).map((e: any) =>
      Number(e),
    );

    if (isAdmin) return;
    if (!userEmpresas.includes(lote.idEmpresa)) {
      throw new ForbiddenException(
        `No tiene permisos para ${accion} este lote`,
      );
    }
    if (currentEmpresaId && currentEmpresaId !== lote.idEmpresa) {
      throw new ForbiddenException("El lote no pertenece a la empresa actual");
    }
  }

  private async assertCultivo(idCultivo: number, user: any) {
    const cultivo = await this.cultivoRepo.findOne({
      where: { id: idCultivo },
    });
    if (!cultivo)
      throw new BadRequestException("El cultivo indicado no existe");
    const userEmpresas: number[] = (user.idEmpresas || []).map((e: any) =>
      Number(e),
    );
    if (cultivo.uidPropietario != null) {
      const isAdmin = user.roles?.includes(Roles.SYS_ADMIN);
      if (
        !isAdmin &&
        cultivo.uidPropietario !== user.id &&
        !(await asesoraAlgunaEmpresa(
          this.cache,
          cultivo.uidPropietario,
          userEmpresas,
        ))
      ) {
        throw new ForbiddenException("El cultivo pertenece a otro asesor");
      }
      return;
    }
    if (cultivo.idEmpresa !== null) {
      const isAdmin = user.roles?.includes(Roles.SYS_ADMIN);
      if (!isAdmin && !userEmpresas.includes(cultivo.idEmpresa)) {
        throw new ForbiddenException(
          "No tiene permisos para usar este cultivo",
        );
      }
    }
  }

  private async assertAseguradora(idAseguradora: number) {
    const aseguradora = await this.aseguradoraRepo.findOne({
      where: { id: idAseguradora },
    });
    if (!aseguradora)
      throw new BadRequestException("La empresa de seguros indicada no existe");
  }

  private async assertVariedad(
    idVariedad: number,
    idCultivo: number,
    user: any,
  ) {
    const variedad = await this.variedadRepo.findOne({
      where: { id: idVariedad },
    });
    if (!variedad)
      throw new BadRequestException("La variedad indicada no existe");
    if (variedad.idCultivo !== idCultivo) {
      throw new BadRequestException(
        "La variedad no pertenece al cultivo seleccionado",
      );
    }
    const userEmpresasV: number[] = (user.idEmpresas || []).map((e: any) =>
      Number(e),
    );
    if (variedad.uidPropietario != null) {
      const isAdminV = user.roles?.includes(Roles.SYS_ADMIN);
      if (
        !isAdminV &&
        variedad.uidPropietario !== user.id &&
        !(await asesoraAlgunaEmpresa(
          this.cache,
          variedad.uidPropietario,
          userEmpresasV,
        ))
      ) {
        throw new ForbiddenException("La variedad pertenece a otro asesor");
      }
      return;
    }
    if (variedad.idEmpresa !== null) {
      const isAdmin = user.roles?.includes(Roles.SYS_ADMIN);
      const userEmpresas: number[] = (user.idEmpresas || []).map((e: any) =>
        Number(e),
      );
      if (!isAdmin && !userEmpresas.includes(variedad.idEmpresa)) {
        throw new ForbiddenException(
          "No tiene permisos para usar esta variedad",
        );
      }
    }
  }

  /**
   * Un ítem de catálogo (labor/insumo/costo) se puede usar en una campaña si:
   *  - es global (sin empresa ni dueño), o
   *  - pertenece a la misma empresa que el lote de la campaña, o
   *  - es del asesor y el dueño lo asesora (propio, o asesora esa empresa).
   */
  private async assertLaborEnScope(
    idLabor: number,
    idEmpresaLote: number,
    user: any,
  ) {
    const labor = await this.laborRepo.findOne({ where: { id: idLabor } });
    if (!labor) throw new BadRequestException("La labor indicada no existe");
    if (labor.uidPropietario != null) {
      if (
        !(await puedeUsarItemAsesorEn(
          this.cache,
          labor.uidPropietario,
          user,
          idEmpresaLote,
        ))
      ) {
        throw new ForbiddenException("La labor pertenece a otro asesor");
      }
      return;
    }
    if (labor.idEmpresa !== null && labor.idEmpresa !== idEmpresaLote) {
      throw new ForbiddenException("La labor pertenece a otra empresa");
    }
    if (labor.idEmpresa !== null) {
      const isAdmin = user.roles?.includes(Roles.SYS_ADMIN);
      const userEmpresas: number[] = (user.idEmpresas || []).map((e: any) =>
        Number(e),
      );
      if (!isAdmin && !userEmpresas.includes(labor.idEmpresa)) {
        throw new ForbiddenException("No tiene permisos para usar esta labor");
      }
    }
  }

  private async assertInsumoEnScope(
    idInsumo: number,
    idEmpresaLote: number,
    user: any,
  ) {
    const insumo = await this.insumoRepo.findOne({ where: { id: idInsumo } });
    if (!insumo) throw new BadRequestException("El insumo indicado no existe");
    if (insumo.uidPropietario != null) {
      if (
        !(await puedeUsarItemAsesorEn(
          this.cache,
          insumo.uidPropietario,
          user,
          idEmpresaLote,
        ))
      ) {
        throw new ForbiddenException("El insumo pertenece a otro asesor");
      }
      return;
    }
    if (insumo.idEmpresa !== null && insumo.idEmpresa !== idEmpresaLote) {
      throw new ForbiddenException("El insumo pertenece a otra empresa");
    }
    if (insumo.idEmpresa !== null) {
      const isAdmin = user.roles?.includes(Roles.SYS_ADMIN);
      const userEmpresas: number[] = (user.idEmpresas || []).map((e: any) =>
        Number(e),
      );
      if (!isAdmin && !userEmpresas.includes(insumo.idEmpresa)) {
        throw new ForbiddenException("No tiene permisos para usar este insumo");
      }
    }
  }

  private async assertCostoEnScope(
    idCosto: number,
    idEmpresaLote: number,
    user: any,
  ) {
    const costo = await this.costoRepo.findOne({ where: { id: idCosto } });
    if (!costo) throw new BadRequestException("El costo indicado no existe");
    if (costo.uidPropietario != null) {
      if (
        !(await puedeUsarItemAsesorEn(
          this.cache,
          costo.uidPropietario,
          user,
          idEmpresaLote,
        ))
      ) {
        throw new ForbiddenException("El costo pertenece a otro asesor");
      }
      return;
    }
    if (costo.idEmpresa !== null && costo.idEmpresa !== idEmpresaLote) {
      throw new ForbiddenException("El costo pertenece a otra empresa");
    }
    if (costo.idEmpresa !== null) {
      const isAdmin = user.roles?.includes(Roles.SYS_ADMIN);
      const userEmpresas: number[] = (user.idEmpresas || []).map((e: any) =>
        Number(e),
      );
      if (!isAdmin && !userEmpresas.includes(costo.idEmpresa)) {
        throw new ForbiddenException("No tiene permisos para usar este costo");
      }
    }
  }
}
