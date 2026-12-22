import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { QueryFailedError, Repository } from "typeorm";
import { Aseguradora } from "../entities/aseguradora.entity";
import { CreateAseguradoraDto } from "./dto/create-aseguradora.dto";
import { UpdateAseguradoraDto } from "./dto/update-aseguradora.dto";
import { FirestoreCacheService } from "../cache/firestore-cache.service";
import {
  aplicarVisibilidadAlcance,
  exigirEdicionAlcance,
  resolverAlcanceCambio,
  resolverAlcanceCreate,
} from "../utils/alcance";
import { assertNombreUnico } from "../utils/nombre";
import { esSysAdmin } from "src/constantes";

@Injectable()
export class AseguradorasService {
  constructor(
    @InjectRepository(Aseguradora)
    private aseguradoraRepo: Repository<Aseguradora>,
    private cache: FirestoreCacheService,
  ) {}

  private userEmpresas(user: any): number[] {
    return (user.idEmpresas || []).map((e: any) => Number(e));
  }

  /**
   * Lista visibles por alcance para el usuario. Con empresa de contexto
   * (planillas de producción): globales + de la empresa + del asesor que
   * asesora esa empresa + propios del asesor. Sin contexto: globales +
   * propios (empresa/asesor) — incluye los propios del asesor/productor.
   */
  async findAll(
    user: any,
    opts: {
      soloActivas?: boolean;
      currentEmpresaId?: number;
      scope?: string;
      uidAsesor?: string;
    } = {},
  ) {
    const qb = this.aseguradoraRepo
      .createQueryBuilder("aseguradora")
      .leftJoinAndSelect("aseguradora.empresa", "empresa");
    if (opts.soloActivas) qb.andWhere("aseguradora.activo = true");
    const isAdmin = esSysAdmin(user);

    if (opts.scope === "global") {
      qb.andWhere(
        "aseguradora.id_empresa IS NULL AND aseguradora.uid_propietario IS NULL",
      );
    } else if (opts.scope === "empresa") {
      if (opts.currentEmpresaId) {
        qb.andWhere("aseguradora.id_empresa = :eid", {
          eid: opts.currentEmpresaId,
        });
      } else {
        qb.andWhere("1 = 0");
      }
    } else if (opts.scope === "asesor") {
      qb.andWhere("aseguradora.uid_propietario IS NOT NULL");
      if (opts.uidAsesor) {
        qb.andWhere("aseguradora.uid_propietario = :uidA", {
          uidA: opts.uidAsesor,
        });
      }
      // Sin esto, un asesor veía las aseguradoras de TODOS los asesores.
      if (!isAdmin) {
        await aplicarVisibilidadAlcance({
          qb,
          alias: "aseguradora",
          user,
          ids: this.userEmpresas(user),
          currentEmpresaId: opts.currentEmpresaId,
          cache: this.cache,
          soloConDuenio: true,
        });
      }
    } else if (!isAdmin) {
      // El sys-admin ve todo; aplicarle la visibilidad de no-admin lo
      // dejaba sólo con las globales en "Todas".
      await aplicarVisibilidadAlcance({
        qb,
        alias: "aseguradora",
        user,
        ids: this.userEmpresas(user),
        currentEmpresaId: opts.currentEmpresaId,
        cache: this.cache,
      });
    }

    qb.orderBy("aseguradora.nombre", "ASC");
    return qb.getMany();
  }

  async findOne(id: number) {
    const aseguradora = await this.aseguradoraRepo.findOne({ where: { id } });
    if (!aseguradora)
      throw new NotFoundException("Empresa de seguros no encontrada");
    return aseguradora;
  }

  async create(
    dto: CreateAseguradoraDto,
    user: any,
    currentEmpresaId?: number,
  ) {
    const nombre = (dto.nombre ?? "").trim();
    if (!nombre) throw new BadRequestException("El nombre es obligatorio");

    const scope = await resolverAlcanceCreate({
      alcance: dto.alcance ?? "empresa",
      uidAsesor: dto.uidAsesor,
      idEmpresa: dto.idEmpresa,
      currentEmpresaId,
      user,
      cache: this.cache,
    });
    await assertNombreUnico(
      this.aseguradoraRepo,
      nombre,
      scope.idEmpresa,
      undefined,
      scope.uidPropietario,
    );

    const aseguradora = this.aseguradoraRepo.create({
      nombre,
      uidPropietario: scope.uidPropietario,
      idEmpresa: scope.idEmpresa,
    });
    try {
      return await this.aseguradoraRepo.save(aseguradora);
    } catch (e) {
      if (e instanceof QueryFailedError && (e as any).code === "23505") {
        throw new BadRequestException(
          `Ya existe una empresa de seguros con el nombre "${nombre}" en este ámbito.`,
        );
      }
      throw e;
    }
  }

  async update(id: number, dto: UpdateAseguradoraDto, user: any) {
    const aseguradora = await this.findOne(id);
    exigirEdicionAlcance(
      aseguradora,
      user,
      this.userEmpresas(user),
      "empresa de seguros",
    );

    if (dto.nombre !== undefined) {
      const nombre = dto.nombre.trim();
      if (!nombre) throw new BadRequestException("El nombre es obligatorio");
      aseguradora.nombre = nombre;
    }
    if (dto.activo !== undefined) aseguradora.activo = dto.activo;

    const cambio = await resolverAlcanceCambio({
      alcance: dto.alcance,
      uidAsesor: dto.uidAsesor,
      idEmpresa: dto.idEmpresa,
      actual: {
        uidPropietario: aseguradora.uidPropietario,
        idEmpresa: aseguradora.idEmpresa,
      },
      user,
      cache: this.cache,
    });
    if (cambio) {
      aseguradora.uidPropietario = cambio.uidPropietario;
      aseguradora.idEmpresa = cambio.idEmpresa;
    }

    await assertNombreUnico(
      this.aseguradoraRepo,
      aseguradora.nombre,
      aseguradora.idEmpresa,
      id,
      aseguradora.uidPropietario,
    );

    try {
      return await this.aseguradoraRepo.save(aseguradora);
    } catch (e) {
      if (e instanceof QueryFailedError && (e as any).code === "23505") {
        throw new BadRequestException(
          `Ya existe una empresa de seguros con el nombre "${aseguradora.nombre}" en este ámbito.`,
        );
      }
      throw e;
    }
  }
}
