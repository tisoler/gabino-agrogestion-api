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
import { Lote } from "../entities/lote.entity";
import { Campo } from "../entities/campo.entity";
import { Empresa } from "../entities/empresa.entity";
import { esSysAdmin, tieneRolAsesor } from "src/constantes";
import { PREFIJO_E2E_REGEX } from "./dto/limpiar-e2e.dto";
import * as admin from "firebase-admin";

interface ItemScope {
  id: number;
  nombre?: string | null;
  descripcion?: string | null;
  idEmpresa?: number | null;
  uidPropietario?: string | null;
  idUsuario?: string | null;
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
    @InjectRepository(Lote)
    private readonly loteRepo: Repository<Lote>,
    @InjectRepository(Campo)
    private readonly campoRepo: Repository<Campo>,
    @InjectRepository(Empresa)
    private readonly empresaRepo: Repository<Empresa>,
  ) {}

  private puedeBorrar(
    item: ItemScope,
    user: any,
    userEmpresas: number[],
  ): boolean {
    if (esSysAdmin(user)) return true;
    if (!tieneRolAsesor(user?.roles)) return false;
    if (item.uidPropietario != null) return item.uidPropietario === user?.id;
    if (item.idUsuario != null && item.idUsuario === user?.id) return true;
    if (item.idEmpresa != null) return userEmpresas.includes(item.idEmpresa);
    return false; // global: sólo sys-admin
  }

  private async buscarPorPrefijo<T extends ItemScope>(
    repo: Repository<T>,
    prefijoLower: string,
    campo: "nombre" | "descripcion" = "nombre",
  ): Promise<T[]> {
    return repo
      .createQueryBuilder("x")
      .where(`starts_with(LOWER(x.${campo}), :prefijo)`, {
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
    puede?: (item: T) => boolean,
  ): Promise<{ eliminados: number; omitidos: number; ids: number[] }> {
    let eliminados = 0;
    let omitidos = 0;
    const ids: number[] = [];
    for (const item of items) {
      const ok = puede
        ? puede(item)
        : this.puedeBorrar(item, user, userEmpresas);
      if (!ok) {
        omitidos++;
        continue;
      }
      try {
        await repo.delete(item.id);
        eliminados++;
        ids.push(item.id);
      } catch (e) {
        // Referenciado por otros registros (FK 23503) u otro error: se saltea.
        omitidos++;
        this.logger.warn(
          `No se pudo borrar ${label} #${item.id}: ${(e as Error)?.message ?? e}`,
        );
      }
    }
    return { eliminados, omitidos, ids };
  }

  /**
   * Al borrar una empresa E2E, quitar su id de `idEmpresas` en los docs de
   * usuarios (Firestore): el alta como asesor lo agrega ahí y no hay FK que
   * lo limpie. Best-effort: cualquier falla se loguea y no aborta la limpieza.
   */
  private async quitarEmpresaDeUsuarios(empresaId: number): Promise<void> {
    if (!admin.apps.length) return;
    try {
      const db = admin.firestore();
      const snap = await db.collection("usuarios").get();
      const batch = db.batch();
      let n = 0;
      for (const doc of snap.docs) {
        const ids = doc.data()?.idEmpresas;
        const arr = Array.isArray(ids)
          ? ids.map((e: unknown) => Number(e))
          : [];
        if (arr.includes(empresaId)) {
          batch.update(doc.ref, {
            idEmpresas: admin.firestore.FieldValue.arrayRemove(
              empresaId,
              String(empresaId),
            ),
          });
          n++;
        }
      }
      if (n > 0) {
        await batch.commit();
        this.logger.log(`Empresa ${empresaId} removida de ${n} usuario(s)`);
      }
    } catch (e) {
      this.logger.warn(
        `No se pudo quitar la empresa ${empresaId} de los usuarios: ${(e as Error)?.message ?? e}`,
      );
    }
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

    // Lotes y campos primero: referencias entre ellos y hacia la empresa
    // impiden borrar en otro orden. El lote se busca por descripcion.
    acumular(
      "lotes",
      await this.borrarItems(
        this.loteRepo,
        await this.buscarPorPrefijo(this.loteRepo, prefijoLower, "descripcion"),
        user,
        userEmpresas,
        "lote",
      ),
    );
    acumular(
      "campos",
      await this.borrarItems(
        this.campoRepo,
        await this.buscarPorPrefijo(this.campoRepo, prefijoLower),
        user,
        userEmpresas,
        "campo",
      ),
    );

    // Cultivos para saber qué variedades hijas entran (aunque su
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
    // Empresas al final (FKs desde lotes/campos/catálogos ya resueltas).
    // La empresa no tiene dueño: la guarda es el prefijo E2E + rol asesor/sys.
    const resEmpresas = await this.borrarItems(
      this.empresaRepo,
      await this.buscarPorPrefijo(this.empresaRepo, prefijoLower),
      user,
      userEmpresas,
      "empresa",
      () => esSysAdmin(user) || tieneRolAsesor(user?.roles),
    );
    acumular("empresas", resEmpresas);
    for (const empresaId of resEmpresas.ids) {
      await this.quitarEmpresaDeUsuarios(empresaId);
    }

    this.logger.log(
      `Limpieza E2E prefijo=${prefijo} uid=${user?.id} eliminados=${JSON.stringify(eliminados)} omitidos=${JSON.stringify(omitidos)}`,
    );
    return { prefijo, eliminados, omitidos };
  }
}
