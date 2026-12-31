import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { QueryFailedError, Repository } from "typeorm";
import {
  MalezaPeste,
  type CategoriaMalezaPeste,
} from "../entities/maleza-peste.entity";
import { CreateMalezaPesteDto } from "./dto/create-maleza-peste.dto";
import { UpdateMalezaPesteDto } from "./dto/update-maleza-peste.dto";
import { FirestoreCacheService } from "../cache/firestore-cache.service";
import { aplicarVisibilidadAlcance } from "../utils/alcance";
import { assertNombreUnico } from "../utils/nombre";
import { esAsesorAdmin, esSysAdmin } from "src/constantes";

@Injectable()
export class MalezasPestesService {
  constructor(
    @InjectRepository(MalezaPeste)
    private readonly repo: Repository<MalezaPeste>,
    private cache: FirestoreCacheService,
  ) {}

  private userEmpresas(user: any): number[] {
    return (user.idEmpresas || []).map((e: any) => Number(e));
  }

  /** Gestión de globales: sys-admin y asesor-admin (como Variedades). */
  private puedeGestionar(user: any): boolean {
    return esSysAdmin(user) || esAsesorAdmin(user);
  }

  private exigirGestion(user: any): void {
    if (!this.puedeGestionar(user)) {
      throw new ForbiddenException(
        "Solo sys-admin y asesor-admin pueden gestionar el catálogo global de malezas y pestes.",
      );
    }
  }

  async findAll(
    user: any,
    opts: {
      soloActivas?: boolean;
      currentEmpresaId?: number;
      scope?: string;
      uidAsesor?: string;
      categoria?: string;
    } = {},
  ) {
    const qb = this.repo
      .createQueryBuilder("mp")
      .leftJoinAndSelect("mp.empresa", "empresa");
    if (opts.soloActivas) qb.andWhere("mp.activo = true");
    if (opts.categoria === "maleza" || opts.categoria === "peste") {
      qb.andWhere("mp.categoria = :categoria", {
        categoria: opts.categoria as CategoriaMalezaPeste,
      });
    }
    const isAdmin = esSysAdmin(user);

    if (opts.scope === "global") {
      qb.andWhere("mp.id_empresa IS NULL AND mp.uid_propietario IS NULL");
    } else if (opts.scope === "empresa") {
      if (opts.currentEmpresaId) {
        qb.andWhere("mp.id_empresa = :eid", {
          eid: opts.currentEmpresaId,
        });
      } else {
        qb.andWhere("1 = 0");
      }
    } else if (opts.scope === "asesor") {
      qb.andWhere("mp.uid_propietario IS NOT NULL");
      if (opts.uidAsesor) {
        qb.andWhere("mp.uid_propietario = :uidA", { uidA: opts.uidAsesor });
      }
      if (!isAdmin) {
        await aplicarVisibilidadAlcance({
          qb,
          alias: "mp",
          user,
          ids: this.userEmpresas(user),
          currentEmpresaId: opts.currentEmpresaId,
          cache: this.cache,
          soloConDuenio: true,
        });
      }
    } else if (!isAdmin) {
      await aplicarVisibilidadAlcance({
        qb,
        alias: "mp",
        user,
        ids: this.userEmpresas(user),
        currentEmpresaId: opts.currentEmpresaId,
        cache: this.cache,
      });
    }

    qb.orderBy("mp.categoria", "ASC").addOrderBy("mp.nombre", "ASC");
    return qb.getMany();
  }

  async findOne(id: number) {
    const item = await this.repo.findOne({
      where: { id },
      relations: { empresa: true },
    });
    if (!item) throw new NotFoundException("Término no encontrado");
    return item;
  }

  async create(
    dto: CreateMalezaPesteDto,
    user: any,
    _currentEmpresaId?: number,
  ) {
    void _currentEmpresaId;
    this.exigirGestion(user);
    const nombre = (dto.nombre ?? "").trim();
    if (!nombre) throw new BadRequestException("El nombre es obligatorio");

    // Catálogo solo global: se ignoran alcance/asesor/empresa del DTO.
    await assertNombreUnico(this.repo, nombre, null, undefined, null);

    const item = this.repo.create({
      nombre,
      categoria: dto.categoria,
      descripcion: dto.descripcion?.trim() ? dto.descripcion.trim() : null,
      uidPropietario: null,
      idEmpresa: null,
    });
    try {
      return await this.repo.save(item);
    } catch (e) {
      if (e instanceof QueryFailedError && (e as any).code === "23505") {
        throw new BadRequestException(
          `Ya existe un término con el nombre "${nombre}" en este ámbito.`,
        );
      }
      throw e;
    }
  }

  async update(id: number, dto: UpdateMalezaPesteDto, user: any) {
    this.exigirGestion(user);
    const item = await this.findOne(id);

    if (dto.nombre !== undefined) {
      const nombre = dto.nombre.trim();
      if (!nombre) throw new BadRequestException("El nombre es obligatorio");
      item.nombre = nombre;
    }
    if (dto.categoria !== undefined) item.categoria = dto.categoria;
    if (dto.descripcion !== undefined) {
      item.descripcion = dto.descripcion?.trim()
        ? dto.descripcion.trim()
        : null;
    }
    if (dto.activo !== undefined) item.activo = dto.activo;

    // Solo global: cualquier fila queda normalizada a global al editarla.
    item.uidPropietario = null;
    item.idEmpresa = null;

    await assertNombreUnico(this.repo, item.nombre, null, id, null);

    try {
      return await this.repo.save(item);
    } catch (e) {
      if (e instanceof QueryFailedError && (e as any).code === "23505") {
        throw new BadRequestException(
          `Ya existe un término con el nombre "${item.nombre}" en este ámbito.`,
        );
      }
      throw e;
    }
  }
}
