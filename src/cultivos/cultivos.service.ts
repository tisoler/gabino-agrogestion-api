import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { Cultivo } from "../entities/cultivo.entity";
import { Variedad } from "../entities/variedad.entity";
import { CreateCultivoDto } from "./dto/create-cultivo.dto";
import { UpdateCultivoDto } from "./dto/update-cultivo.dto";
import { CreateVariedadDto } from "./dto/create-variedad.dto";
import { UpdateVariedadDto } from "./dto/update-variedad.dto";
import {
  Roles,
  esAsesorAdmin,
  esSysAdmin,
  tieneRolAsesor,
} from "src/constantes";
import {
  assertNombreUnico,
  normalizeNombre,
  translateUniqueViolation,
} from "../utils/nombre";
import {
  aplicarVisibilidadAlcance,
  exigirEdicionAlcance,
  resolverAlcanceCambio,
  resolverAlcanceCreate,
  uidsAsesoresDeEmpresa,
} from "../utils/alcance";
import { FirestoreCacheService } from "../cache/firestore-cache.service";

@Injectable()
export class CultivosService {
  constructor(
    @InjectRepository(Cultivo)
    private cultivoRepository: Repository<Cultivo>,
    @InjectRepository(Variedad)
    private variedadRepository: Repository<Variedad>,
    private cache: FirestoreCacheService,
  ) {}

  /** En Variedades, asesor-admin actúa como sys-admin (el resto, como asesor). */
  private esAdminVariedad(user: any): boolean {
    return esSysAdmin(user) || esAsesorAdmin(user);
  }

  /** UIDs de asesores (incl. asesor-admin) que asesoran alguna empresa del usuario. */
  private async asesoresVisibles(
    user: any,
    currentEmpresaId?: number | null,
  ): Promise<string[]> {
    const ids: number[] = (user?.idEmpresas || [])
      .map((e: any) => Number(e))
      .filter((n: number) => Number.isFinite(n) && n > 0);
    if (currentEmpresaId && Number.isFinite(Number(currentEmpresaId))) {
      const c = Number(currentEmpresaId);
      if (c > 0 && !ids.includes(c)) ids.push(c);
    }
    if (ids.length === 0) return [];
    const set = new Set<string>();
    for (const id of ids) {
      const uids = await uidsAsesoresDeEmpresa(this.cache, id).catch(() => []);
      for (const u of uids) set.add(u);
    }
    if (user?.id) set.delete(user.id);
    return [...set];
  }

  /**
   * Unicidad de variedad por cultivo + alcance (sólo activas):
   *  - global: choca con otra global del mismo cultivo.
   *  - asesor U: choca con una global o del mismo asesor U (dos asesores
   *    pueden tener la misma variedad en un cultivo global).
   *  - empresa N: choca con una global o de la misma empresa N.
   */
  private async assertVariedadNombreUnico(opts: {
    idCultivo: number;
    nombre: string;
    uidPropietario: string | null;
    idEmpresa: number | null;
    excludeId?: number;
  }): Promise<void> {
    const lower = opts.nombre.trim().toLowerCase();
    if (!lower) return;
    const qb = this.variedadRepository
      .createQueryBuilder("x")
      .where("x.id_cultivo = :idCultivo", { idCultivo: opts.idCultivo })
      .andWhere("LOWER(x.nombre) = :lower", { lower })
      .andWhere("x.activo = true");
    if (opts.uidPropietario == null && opts.idEmpresa == null) {
      qb.andWhere("x.uid_propietario IS NULL AND x.id_empresa IS NULL");
    } else if (opts.uidPropietario != null) {
      // Sin exigir id_empresa NULL: cubre filas legadas con ambos seteados.
      qb.andWhere(
        "((x.uid_propietario IS NULL AND x.id_empresa IS NULL) OR x.uid_propietario = :uidVar)",
        { uidVar: opts.uidPropietario },
      );
    } else {
      qb.andWhere(
        "((x.uid_propietario IS NULL AND x.id_empresa IS NULL) OR (x.uid_propietario IS NULL AND x.id_empresa = :empVar))",
        { empVar: opts.idEmpresa },
      );
    }
    if (opts.excludeId !== undefined) {
      qb.andWhere("x.id <> :excludeId", { excludeId: opts.excludeId });
    }
    const conflict = await qb.getOne();
    if (conflict) {
      throw new BadRequestException(
        `Ya existe una variedad con el nombre "${opts.nombre}" para este cultivo en este ámbito.`,
      );
    }
  }

  async findAll(
    user: any,
    all?: boolean,
    companyIds?: string,
    currentEmpresaId?: number,
    soloActivos?: boolean,
    scope?: string,
    uidAsesor?: string,
  ) {
    const isAdmin = user.roles?.includes(Roles.SYS_ADMIN);

    // Variedades visibles: sys-admin/asesor-admin ven todas (en variedades
    // asesor-admin actúa como admin); el resto ve globales, las propias del
    // asesor, las de sus empresas y las de asesores que asesoran sus empresas.
    // Importante en cultivos globales: dos asesores pueden tener la misma
    // variedad y cada uno sólo debe ver la suya (+ globales).
    let variedadCond: string | undefined;
    let variedadParams: Record<string, unknown> | undefined;
    if (!this.esAdminVariedad(user)) {
      const idsVar: number[] = (user.idEmpresas || [])
        .map((e: any) => Number(e))
        .filter((n: number) => Number.isFinite(n) && n > 0);
      const asesoresVar = await this.asesoresVisibles(
        user,
        currentEmpresaId,
      ).catch(() => []);
      const parts: string[] = [
        "(variedad.uid_propietario IS NULL AND variedad.id_empresa IS NULL)",
      ];
      variedadParams = {};
      if (user?.id) {
        parts.push("variedad.uid_propietario = :varUid");
        variedadParams.varUid = user.id;
      }
      if (idsVar.length > 0) {
        parts.push(
          "(variedad.uid_propietario IS NULL AND variedad.id_empresa IN (:...varEmpresas))",
        );
        variedadParams.varEmpresas = idsVar;
      }
      if (asesoresVar.length > 0) {
        parts.push("variedad.uid_propietario IN (:...varAsesores)");
        variedadParams.varAsesores = asesoresVar;
      }
      variedadCond = parts.join(" OR ");
    }

    const query = this.cultivoRepository
      .createQueryBuilder("cultivo")
      .leftJoinAndSelect(
        "cultivo.variedades",
        "variedad",
        variedadCond,
        variedadParams,
      );

    // Filtros unificados para todos los roles (sys-admin, asesor, productor):
    if (scope === "global") {
      query
        .andWhere("cultivo.id_empresa IS NULL")
        .andWhere("cultivo.uid_propietario IS NULL");
    } else if (scope === "asesor") {
      // Ítems de asesor (con dueño). Opcionalmente de un asesor puntual.
      query.andWhere("cultivo.uid_propietario IS NOT NULL");
      if (uidAsesor) {
        query.andWhere("cultivo.uid_propietario = :filtroAsesor", {
          filtroAsesor: uidAsesor,
        });
      }
      if (!isAdmin) {
        const idsAsesor: number[] = (user.idEmpresas || [])
          .map((e: any) => Number(e))
          .filter((n) => Number.isFinite(n) && n > 0);
        await aplicarVisibilidadAlcance({
          qb: query,
          alias: "cultivo",
          user,
          ids: idsAsesor,
          currentEmpresaId,
          cache: this.cache,
          soloConDuenio: true,
        });
      }
    } else if (scope === "empresa") {
      if (currentEmpresaId) {
        query.andWhere("cultivo.id_empresa = :companyId", {
          companyId: currentEmpresaId,
        });
      } else {
        return [];
      }
    } else {
      if (!isAdmin) {
        const ids: number[] = (user.idEmpresas || [])
          .map((e: any) => Number(e))
          .filter((n) => Number.isFinite(n) && n > 0);
        await aplicarVisibilidadAlcance({
          qb: query,
          alias: "cultivo",
          user,
          ids,
          currentEmpresaId,
          cache: this.cache,
        });
      }
    }

    if (soloActivos) {
      query.andWhere("cultivo.activo = true");
    }

    return query.getMany();
  }

  async findOne(id: number, user?: any, currentEmpresaId?: number | null) {
    const cultivo = await this.cultivoRepository.findOne({
      where: { id },
      relations: ["variedades"],
    });
    if (!cultivo) throw new NotFoundException("Cultivo no encontrado");
    if (user && !this.esAdminVariedad(user)) {
      const idsVar: number[] = (user.idEmpresas || [])
        .map((e: any) => Number(e))
        .filter((n: number) => Number.isFinite(n) && n > 0);
      const asesoresVar = new Set(
        await this.asesoresVisibles(user, currentEmpresaId).catch(() => []),
      );
      cultivo.variedades = (cultivo.variedades || []).filter((v) => {
        if (v.uidPropietario != null) {
          return (
            v.uidPropietario === user.id || asesoresVar.has(v.uidPropietario)
          );
        }
        if (v.idEmpresa != null) return idsVar.includes(v.idEmpresa);
        return true; // global
      });
    }
    return cultivo;
  }

  async create(
    createCultivoDto: CreateCultivoDto,
    user: any,
    currentEmpresaId?: number,
  ) {
    const { alcance, uidAsesor, ...resto } = createCultivoDto;
    const scope = await resolverAlcanceCreate({
      alcance,
      uidAsesor,
      idEmpresa: createCultivoDto.idEmpresa,
      currentEmpresaId,
      user,
      cache: this.cache,
    });

    const nombre = normalizeNombre(createCultivoDto.nombre);
    await assertNombreUnico(
      this.cultivoRepository,
      nombre,
      scope.idEmpresa,
      undefined,
      scope.uidPropietario,
    );

    try {
      const cultivo = this.cultivoRepository.create({
        ...resto,
        nombre,
        uidPropietario: scope.uidPropietario,
        idEmpresa: scope.idEmpresa,
      });
      return await this.cultivoRepository.save(cultivo);
    } catch (e) {
      translateUniqueViolation(e, "cultivo");
    }
  }

  async update(id: number, updateCultivoDto: UpdateCultivoDto, user: any) {
    const cultivo = await this.cultivoRepository.findOne({ where: { id } });
    if (!cultivo) throw new NotFoundException("Cultivo no encontrado");

    const isAdmin = user.roles?.includes(Roles.SYS_ADMIN);
    const userEmpresas: number[] = (user.idEmpresas || []).map((e: any) =>
      Number(e),
    );

    exigirEdicionAlcance(cultivo, user, userEmpresas, "cultivo");

    // Empresa destino (alcance). Un no-admin sólo puede mover entre sus propias
    // empresas (nunca a global); con alcance explícito vale la regla general.
    if (updateCultivoDto.alcance !== undefined) {
      const cambio = await resolverAlcanceCambio({
        alcance: updateCultivoDto.alcance,
        uidAsesor: updateCultivoDto.uidAsesor,
        idEmpresa: updateCultivoDto.idEmpresa,
        actual: {
          uidPropietario: cultivo.uidPropietario,
          idEmpresa: cultivo.idEmpresa,
        },
        user,
        cache: this.cache,
      });
      if (cambio) {
        await assertNombreUnico(
          this.cultivoRepository,
          normalizeNombre(updateCultivoDto.nombre ?? cultivo.nombre),
          cambio.idEmpresa,
          id,
          cambio.uidPropietario,
        );
        cultivo.uidPropietario = cambio.uidPropietario;
        cultivo.idEmpresa = cambio.idEmpresa;
      }
    } else if (
      updateCultivoDto.idEmpresa !== undefined &&
      updateCultivoDto.idEmpresa !== cultivo.idEmpresa
    ) {
      if (cultivo.uidPropietario != null) {
        throw new ForbiddenException(
          "Para cambiar el alcance de este cultivo indique alcance",
        );
      }
      const nuevaEmpresa = updateCultivoDto.idEmpresa;
      if (!isAdmin) {
        if (nuevaEmpresa === null || !userEmpresas.includes(nuevaEmpresa)) {
          throw new ForbiddenException(
            "No tiene permisos para cambiar el alcance a esa empresa",
          );
        }
      }
      await assertNombreUnico(
        this.cultivoRepository,
        normalizeNombre(updateCultivoDto.nombre ?? cultivo.nombre),
        nuevaEmpresa,
        id,
        null,
      );
      cultivo.idEmpresa = nuevaEmpresa;
    }

    if (updateCultivoDto.nombre !== undefined) {
      const nuevoNombre = normalizeNombre(updateCultivoDto.nombre);
      if (nuevoNombre !== cultivo.nombre) {
        await assertNombreUnico(
          this.cultivoRepository,
          nuevoNombre,
          cultivo.idEmpresa,
          id,
          cultivo.uidPropietario,
        );
        cultivo.nombre = nuevoNombre;
      }
    }

    if (updateCultivoDto.descripcion !== undefined) {
      cultivo.descripcion = updateCultivoDto.descripcion;
    }

    if (updateCultivoDto.tipoCosecha !== undefined) {
      cultivo.tipoCosecha = updateCultivoDto.tipoCosecha;
    }

    if (updateCultivoDto.activo !== undefined) {
      cultivo.activo = updateCultivoDto.activo;
    }

    try {
      return await this.cultivoRepository.save(cultivo);
    } catch (e) {
      translateUniqueViolation(e, "cultivo");
    }
  }

  async createVariedad(
    createVariedadDto: CreateVariedadDto,
    user: any,
    currentEmpresaId?: number,
  ) {
    const cultivo = await this.cultivoRepository.findOne({
      where: { id: createVariedadDto.idCultivo },
    });
    if (!cultivo) throw new NotFoundException("Cultivo no encontrado");

    const adminVariedad = this.esAdminVariedad(user);
    const esAsesor = tieneRolAsesor(user?.roles);
    const userEmpresas: number[] = (user.idEmpresas || []).map((e: any) =>
      Number(e),
    );

    // Alcance de la variedad según el cultivo padre y el rol:
    //  - Cultivo de asesor: hereda el dueño (sólo ese asesor o adminVariedad).
    //  - Cultivo de empresa: hereda esa empresa (sólo sus usuarios o admin).
    //  - Cultivo global: adminVariedad crea global; un asesor crea del asesor
    //    (uid propio, usable en todos sus productores); un productor conserva
    //    el alcance empresa actual.
    let uidPropietario: string | null;
    let idEmpresa: number | null;
    if (cultivo.uidPropietario != null) {
      if (!adminVariedad && cultivo.uidPropietario !== user.id) {
        throw new ForbiddenException(
          "No tiene permisos para agregar una variedad a este cultivo",
        );
      }
      uidPropietario = cultivo.uidPropietario;
      idEmpresa = null;
    } else if (cultivo.idEmpresa !== null) {
      if (!adminVariedad && !userEmpresas.includes(cultivo.idEmpresa)) {
        throw new ForbiddenException(
          "No tiene permisos para agregar una variedad a este cultivo",
        );
      }
      uidPropietario = null;
      idEmpresa = cultivo.idEmpresa;
    } else if (adminVariedad) {
      uidPropietario = null;
      idEmpresa = null;
    } else if (esAsesor && user?.id) {
      uidPropietario = user.id;
      idEmpresa = null;
    } else if (
      currentEmpresaId != null &&
      userEmpresas.includes(Number(currentEmpresaId))
    ) {
      uidPropietario = null;
      idEmpresa = Number(currentEmpresaId);
    } else if (
      createVariedadDto.idEmpresa != null &&
      userEmpresas.includes(Number(createVariedadDto.idEmpresa))
    ) {
      uidPropietario = null;
      idEmpresa = Number(createVariedadDto.idEmpresa);
    } else {
      throw new ForbiddenException(
        "No tiene permisos para agregar una variedad a este cultivo",
      );
    }

    const nombre = normalizeNombre(createVariedadDto.nombre);
    await this.assertVariedadNombreUnico({
      idCultivo: cultivo.id,
      nombre,
      uidPropietario,
      idEmpresa,
    });

    try {
      const variedad = this.variedadRepository.create({
        idCultivo: cultivo.id,
        nombre,
        idEmpresa,
        uidPropietario,
      });
      return await this.variedadRepository.save(variedad);
    } catch (e) {
      translateUniqueViolation(e, "variedad");
    }
  }

  async updateVariedad(
    id: number,
    updateVariedadDto: UpdateVariedadDto,
    user: any,
  ) {
    const variedad = await this.variedadRepository.findOne({ where: { id } });
    if (!variedad) throw new NotFoundException("Variedad no encontrada");

    const userEmpresas: number[] = (user.idEmpresas || []).map((e: any) =>
      Number(e),
    );

    // asesor-admin actúa como sys-admin en Variedades: edita cualquiera.
    if (!this.esAdminVariedad(user)) {
      exigirEdicionAlcance(variedad, user, userEmpresas, "variedad");
    }

    // La variedad no cambia de alcance ni de cultivo.
    const resto: Partial<UpdateVariedadDto> = { ...updateVariedadDto };
    delete resto.idEmpresa;
    delete resto.idCultivo;

    if (resto.nombre !== undefined) {
      resto.nombre = normalizeNombre(resto.nombre);
    }
    // Unicidad scoped al renombrar (o al reactivar con el nombre actual).
    const renombra =
      resto.nombre !== undefined && resto.nombre !== variedad.nombre;
    const reactiva = resto.activo === true && variedad.activo === false;
    if (renombra || reactiva) {
      await this.assertVariedadNombreUnico({
        idCultivo: variedad.idCultivo,
        nombre: resto.nombre ?? variedad.nombre,
        uidPropietario: variedad.uidPropietario ?? null,
        idEmpresa: variedad.idEmpresa ?? null,
        excludeId: variedad.id,
      });
    }
    Object.assign(variedad, resto);
    try {
      return await this.variedadRepository.save(variedad);
    } catch (e) {
      translateUniqueViolation(e, "variedad");
    }
  }
}
