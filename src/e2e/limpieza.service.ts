import { BadRequestException, Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { Cultivo } from "../entities/cultivo.entity";
import { Variedad } from "../entities/variedad.entity";
import { Labor } from "../entities/labor.entity";
import { Insumo } from "../entities/insumo.entity";
import { Costo } from "../entities/costo.entity";
import { Aseguradora } from "../entities/aseguradora.entity";
import { CategoriaInsumo } from "../entities/categoria-insumo.entity";
import { esSysAdmin, tieneRolAsesor } from "src/constantes";
import { PREFIJO_E2E_REGEX } from "./dto/limpiar-e2e.dto";

interface ItemScope {
  id: number;
  nombre: string;
  idEmpresa?: number | null;
  uidPropietario?: string | null;
}

export interface ResultadoLimpieza {
  prefijo: string;
  eliminados: Record<string, number>;
  omitidos: Record<string, number>;
}

/**
 * Borrado físico de los datos generados por los tests E2E.
 *
 * Guardas (todas obligatorias):
 *  - El prefijo debe matchear ^E2E(-...)?$ (revalidado acá, no sólo en el DTO).
 *  - Sólo se borra el ítem si sys-admin, o si es del propio asesor
 *    (uid propio o empresa del usuario). Los globales quedan para sys-admin.
 *  - Si el ítem está referenciado (FK), se saltea y se cuenta como omitido.
 *
 * Sirve tanto para la limpieza de la corrida (`E2E-<run>`) como para purgar
 * todo lo histórico generado (`E2E-`).
 */
@Injectable()
export class LimpiezaService {
  private readonly logger = new Logger(LimpiezaService.name);

  constructor(
    @InjectRepository(Cultivo)
    private readonly cultivoRepo: Repository<Cultivo>,
    @InjectRepository(Variedad)
    private readonly variedadRepo: Repository<Variedad>,
    @InjectRepository(Labor)
    private readonly laborRepo: Repository<Labor>,
    @InjectRepository(Insumo)
    private readonly insumoRepo: Repository<Insumo>,
    @InjectRepository(Costo)
    private readonly costoRepo: Repository<Costo>,
    @InjectRepository(Aseguradora)
    private readonly aseguradoraRepo: Repository<Aseguradora>,
    @InjectRepository(CategoriaInsumo)
    private readonly categoriaRepo: Repository<CategoriaInsumo>,
  ) {}

  private puedeBorrar(
    item: ItemScope,
    user: any,
    userEmpresas: number[],
  ): boolean {
    if (esSysAdmin(user)) return true;
    if (!tieneRolAsesor(user?.roles)) return false;
    if (item.uidPropietario != null) return item.uidPropietario === user?.id;
    if (item.idEmpresa != null) return userEmpresas.includes(item.idEmpresa);
    return false; // global: sólo sys-admin
  }

  private async buscarPorPrefijo<T extends ItemScope>(
    repo: Repository<T>,
    prefijoLower: string,
  ): Promise<T[]> {
    return repo
      .createQueryBuilder("x")
      .where("starts_with(LOWER(x.nombre), :prefijo)", {
        prefijo: prefijoLower,
      })
      .getMany();
  }

  private async borrarItems<T extends ItemScope>(
    repo: Repository<T>,
    items: T[],
    user: any,
    userEmpresas: number[],
    label: string,
  ): Promise<{ eliminados: number; omitidos: number }> {
    let eliminados = 0;
    let omitidos = 0;
    for (const item of items) {
      if (!this.puedeBorrar(item, user, userEmpresas)) {
        omitidos++;
        continue;
      }
      try {
        await repo.delete(item.id);
        eliminados++;
      } catch (e) {
        // Referenciado por otros registros (FK 23503) u otro error: se saltea.
        omitidos++;
        this.logger.warn(
          `No se pudo borrar ${label} #${item.id} ("${item.nombre}"): ${(e as Error)?.message ?? e}`,
        );
      }
    }
    return { eliminados, omitidos };
  }

  async limpiar(prefijoRaw: string, user: any): Promise<ResultadoLimpieza> {
    const prefijo = (prefijoRaw ?? "").trim();
    if (!PREFIJO_E2E_REGEX.test(prefijo) || prefijo.length < 3) {
      throw new BadRequestException(
        "prefijo inválido: debe empezar con E2E (ej: E2E-mxyrk74 o E2E-)",
      );
    }
    const prefijoLower = prefijo.toLowerCase();
    const userEmpresas: number[] = (user?.idEmpresas || [])
      .map((e: any) => Number(e))
      .filter((n: number) => Number.isFinite(n) && n > 0);

    const eliminados: Record<string, number> = {};
    const omitidos: Record<string, number> = {};
    const acumular = (
      label: string,
      r: { eliminados: number; omitidos: number },
    ) => {
      eliminados[label] = r.eliminados;
      omitidos[label] = r.omitidos;
    };

    // Cultivos primero para saber qué variedades hijas entran (aunque su
    // nombre no tenga el prefijo, si el cultivo se borra, la variedad va).
    const cultivos = await this.buscarPorPrefijo(
      this.cultivoRepo,
      prefijoLower,
    );
    const cultivosBorrables = cultivos.filter((c) =>
      this.puedeBorrar(c, user, userEmpresas),
    );

    const variedadesPorPrefijo = await this.buscarPorPrefijo(
      this.variedadRepo,
      prefijoLower,
    );
    let variedadesExtra: Variedad[] = [];
    if (cultivosBorrables.length > 0) {
      variedadesExtra = await this.variedadRepo
        .createQueryBuilder("x")
        .where("x.id_cultivo IN (:...ids)", {
          ids: cultivosBorrables.map((c) => c.id),
        })
        .getMany();
    }
    const variedadesPorId = new Map<number, Variedad>();
    for (const v of [...variedadesPorPrefijo, ...variedadesExtra]) {
      variedadesPorId.set(v.id, v);
    }
    acumular(
      "variedades",
      await this.borrarItems(
        this.variedadRepo,
        [...variedadesPorId.values()],
        user,
        userEmpresas,
        "variedad",
      ),
    );
    acumular(
      "cultivos",
      await this.borrarItems(
        this.cultivoRepo,
        cultivos,
        user,
        userEmpresas,
        "cultivo",
      ),
    );
    acumular(
      "labores",
      await this.borrarItems(
        this.laborRepo,
        await this.buscarPorPrefijo(this.laborRepo, prefijoLower),
        user,
        userEmpresas,
        "labor",
      ),
    );
    acumular(
      "insumos",
      await this.borrarItems(
        this.insumoRepo,
        await this.buscarPorPrefijo(this.insumoRepo, prefijoLower),
        user,
        userEmpresas,
        "insumo",
      ),
    );
    acumular(
      "costos",
      await this.borrarItems(
        this.costoRepo,
        await this.buscarPorPrefijo(this.costoRepo, prefijoLower),
        user,
        userEmpresas,
        "costo",
      ),
    );
    acumular(
      "aseguradoras",
      await this.borrarItems(
        this.aseguradoraRepo,
        await this.buscarPorPrefijo(this.aseguradoraRepo, prefijoLower),
        user,
        userEmpresas,
        "aseguradora",
      ),
    );
    // Categorías: globales, sólo sys-admin (puedeBorrar ya lo resuelve).
    acumular(
      "categorias",
      await this.borrarItems(
        this.categoriaRepo,
        await this.buscarPorPrefijo(this.categoriaRepo, prefijoLower),
        user,
        userEmpresas,
        "categoría",
      ),
    );

    this.logger.log(
      `Limpieza E2E prefijo=${prefijo} uid=${user?.id} eliminados=${JSON.stringify(eliminados)} omitidos=${JSON.stringify(omitidos)}`,
    );
    return { prefijo, eliminados, omitidos };
  }
}
