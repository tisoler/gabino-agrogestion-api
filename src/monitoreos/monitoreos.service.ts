import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { MonitoreoLote } from "../entities/monitoreo-lote.entity";
import { Campania } from "../entities/campania.entity";
import { Lote } from "../entities/lote.entity";
import { MalezaPeste } from "../entities/maleza-peste.entity";
import { PruebaAsrMedicion } from "../entities/prueba-asr-medicion.entity";
import { Roles } from "../constantes";
import { CreateMonitoreoDto } from "./dto/create-monitoreo.dto";
import { UpdateMonitoreoDto } from "./dto/update-monitoreo.dto";
import { SpacesService } from "../spaces/spaces.service";
import { TranscripcionService } from "./transcripcion.service";
import { VozContenidoService } from "./voz-contenido.service";
import { SherpaParakeetService } from "./sherpa-parakeet.service";

export interface FindMonitoreosFilters {
  currentEmpresaId?: number;
  empresaIds?: number[];
  campanias?: string[];
  idCampo?: number[];
  idLote?: number[];
  idCultivo?: number[];
  idVariedad?: number[];
  idCampania?: number;
  estado?: string;
}

export interface CoberturaLote {
  idLote: number;
  lote: string | null;
  campo: string | null;
  idEmpresa: number;
  empresa: string | null;
  periodo: string;
  ultimoMonitoreo: { id: number; fecha: string; hora: string } | null;
  totalMonitoreos: number;
}

export interface DesdeAudioResultado {
  creado: MonitoreoLote;
  texto: string;
  /** Diagnóstico guardado (sin encabezado si se auto-resolvió el lote). */
  diagnostico: string;
  /** Observaciones separadas por palabra clave (si el audio las trae). */
  observaciones: string | null;
  periodo: string;
  /** Lotes candidatos cuando no hubo resolución única. */
  candidatos?: CoberturaLote[];
  /** Producciones del lote cuando hay más de una en el período. */
  producciones?: {
    id: number;
    cultivo: string | null;
    variedad: string | null;
  }[];
  audioUrl: string | null;
}

@Injectable()
export class MonitoreosService {
  constructor(
    @InjectRepository(MonitoreoLote)
    private monitoreoRepo: Repository<MonitoreoLote>,
    @InjectRepository(Campania) private campaniaRepo: Repository<Campania>,
    @InjectRepository(Lote) private loteRepo: Repository<Lote>,
    @InjectRepository(MalezaPeste)
    private malezaPesteRepo: Repository<MalezaPeste>,
    @InjectRepository(PruebaAsrMedicion)
    private medicionRepo: Repository<PruebaAsrMedicion>,
    private spaces: SpacesService,
    private transcripcion: TranscripcionService,
    private contenido: VozContenidoService,
    private parakeet: SherpaParakeetService,
  ) {}

  private readonly logger = new Logger(MonitoreosService.name);

  // ---------------------------------------------------------------------------
  // Listado (con los mismos filtros de scope que /campanias)
  // ---------------------------------------------------------------------------
  /**
   * Lista monitoreos según el scope del usuario.
   *
   *  - sys-admin: ve todos. Si llega `currentEmpresaId` filtra a esa empresa.
   *  - asesor / productor: ve solo monitoreos de producciones de lotes cuyas
   *    empresas estén en su `idEmpresas`.
   *
   * Trae `campania` (+ lote, campo, cultivo, variedad) para que la grilla
   * muestre productor/lote/cultivo sin un segundo fetch.
   */
  async findAll(user: any, filters: FindMonitoreosFilters = {}) {
    const qb = this.monitoreoRepo
      .createQueryBuilder("m")
      .leftJoinAndSelect("m.campania", "c")
      .leftJoinAndSelect("c.lote", "lote")
      .leftJoinAndSelect("lote.campo", "campo")
      .leftJoinAndSelect("c.cultivo", "cultivo")
      .leftJoinAndSelect("c.variedad", "variedad")
      .where("m.activo = true");

    this.aplicarScope(qb, user, filters);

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
          {
            campos,
          },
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
    if (filters.idCampania) {
      qb.andWhere("m.id_campania = :idCampania", {
        idCampania: filters.idCampania,
      });
    }
    if (filters.estado === "borrador" || filters.estado === "confirmado") {
      qb.andWhere("m.estado = :estado", { estado: filters.estado });
    }

    qb.orderBy("m.fecha", "DESC")
      .addOrderBy("m.hora", "DESC")
      .addOrderBy("m.id", "DESC");
    return qb.getMany();
  }

  async findOne(id: number, user: any): Promise<MonitoreoLote> {
    const monitoreo = await this.monitoreoRepo.findOne({
      where: { id },
      relations: {
        campania: { lote: { campo: true }, cultivo: true, variedad: true },
      },
    });
    if (!monitoreo || !monitoreo.activo) {
      throw new NotFoundException("Monitoreo no encontrado");
    }
    if (monitoreo.idCampania == null) {
      // Borrador sin producción: solo el creador o sys-admin.
      const isAdmin = user.roles?.includes(Roles.SYS_ADMIN);
      const uid = String(user.firebaseUid ?? user.id ?? "");
      if (!isAdmin && (!uid || monitoreo.creadoPorUid !== uid)) {
        throw new ForbiddenException("No tiene permisos sobre este monitoreo");
      }
      return monitoreo;
    }
    await this.assertCampaniaAcceso(monitoreo.campania, user);
    return monitoreo;
  }

  /** Monitoreos de una producción (para /campanias/:id). */
  async findByCampania(
    idCampania: number,
    user: any,
  ): Promise<MonitoreoLote[]> {
    const campania = await this.campaniaOrThrow(idCampania);
    await this.assertCampaniaAcceso(campania, user);
    return this.monitoreoRepo.find({
      where: { idCampania, activo: true },
      order: { fecha: "DESC", hora: "DESC", id: "DESC" },
    });
  }

  async create(dto: CreateMonitoreoDto, user: any): Promise<MonitoreoLote> {
    if (dto.idCampania == null) {
      // Solo borradores de audio pueden nacer sin producción (lote a resolver).
      if (dto.estado !== "borrador") {
        throw new BadRequestException(
          "idCampania es obligatorio salvo borrador de audio",
        );
      }
      const monitoreo = this.monitoreoRepo.create({
        idCampania: null,
        fecha: dto.fecha,
        hora: dto.hora,
        diagnostico: dto.diagnostico.trim(),
        observaciones: dto.observaciones?.trim()
          ? dto.observaciones.trim()
          : null,
        creadoPorUid: user.firebaseUid ?? user.id ?? null,
        activo: true,
        estado: "borrador",
        origen: dto.origen ?? "audio_libre",
      });
      return this.monitoreoRepo.save(monitoreo);
    }
    const campania = await this.campaniaOrThrow(dto.idCampania);
    await this.assertCampaniaAcceso(campania, user);
    const monitoreo = this.monitoreoRepo.create({
      idCampania: campania.id,
      fecha: dto.fecha,
      hora: dto.hora,
      diagnostico: dto.diagnostico.trim(),
      observaciones: dto.observaciones?.trim()
        ? dto.observaciones.trim()
        : null,
      creadoPorUid: user.firebaseUid ?? user.id ?? null,
      activo: true,
      estado: dto.estado === "borrador" ? "borrador" : "confirmado",
      origen: dto.origen ?? "manual",
    });
    return this.monitoreoRepo.save(monitoreo);
  }

  async update(
    id: number,
    dto: UpdateMonitoreoDto,
    user: any,
  ): Promise<MonitoreoLote> {
    const monitoreo = await this.findOne(id, user);
    if (dto.fecha !== undefined) monitoreo.fecha = dto.fecha;
    if (dto.hora !== undefined) monitoreo.hora = dto.hora;
    if (dto.diagnostico !== undefined)
      monitoreo.diagnostico = dto.diagnostico.trim();
    if (dto.observaciones !== undefined)
      monitoreo.observaciones = dto.observaciones?.trim()
        ? dto.observaciones.trim()
        : null;
    if (dto.prescripcionSugerida !== undefined)
      monitoreo.prescripcionSugerida =
        dto.prescripcionSugerida == null
          ? null
          : dto.prescripcionSugerida.map((l) => ({
              idInsumo: l.idInsumo ?? null,
              nombre: l.nombre ?? null,
              cantidadPorHa: l.cantidadPorHa ?? null,
              unidad: l.unidad ?? null,
            }));
    if (dto.idCampania !== undefined) {
      // Resolver un borrador sin producción: asigna la producción validando scope.
      const campania = await this.campaniaOrThrow(dto.idCampania);
      await this.assertCampaniaAcceso(campania, user);
      monitoreo.idCampania = campania.id;
    }
    if (dto.estado !== undefined)
      monitoreo.estado = dto.estado === "borrador" ? "borrador" : "confirmado";
    await this.monitoreoRepo.save(monitoreo);
    // Al confirmar un borrador con audio, el audio se elimina de Spaces
    // (ya cumplió su rol de revisión). No bloquea la confirmación si falla.
    if (dto.estado === "confirmado" && monitoreo.audioUrl) {
      const url = monitoreo.audioUrl;
      try {
        await this.spaces.eliminarPorUrl(url);
      } catch (e) {
        this.logger.warn(
          `No se pudo eliminar audio ${url}: ${(e as Error).message}`,
        );
      }
      monitoreo.audioUrl = null;
      monitoreo.transcripcionEstado = "ok";
      await this.monitoreoRepo.save(monitoreo);
    }
    // Fresco con relaciones (la producción puede haber cambiado).
    return this.findOne(id, user);
  }

  async remove(id: number, user: any): Promise<{ ok: boolean }> {
    const monitoreo = await this.findOne(id, user);
    if (monitoreo.estado === "confirmado") {
      throw new ForbiddenException(
        "Solo se pueden eliminar monitoreos sin confirmar.",
      );
    }
    if (monitoreo.audioUrl) {
      try {
        await this.spaces.eliminarPorUrl(monitoreo.audioUrl);
      } catch (e) {
        this.logger.warn(
          `No se pudo eliminar audio ${monitoreo.audioUrl}: ${(e as Error).message}`,
        );
      }
    }
    monitoreo.activo = false;
    await this.monitoreoRepo.save(monitoreo);
    return { ok: true };
  }

  // ---------------------------------------------------------------------------
  // Cobertura (spike B): último monitoreo por lote en un período
  // ---------------------------------------------------------------------------
  /**
   * Lotes del scope del usuario con su último monitoreo del período (siempre
   * campaña actual salvo `periodo` explícito). Sin monitoreo → primero
   * (`ultimoMonitoreo: null`); luego por fecha/hora asc (los más lejanos).
   */
  async cobertura(user: any, periodo?: string): Promise<CoberturaLote[]> {
    const per = periodo?.match(/^\d{2}\/\d{2}$/) ? periodo : periodoActual();
    const lotes = await this.lotesEnScope(user);
    if (lotes.length === 0) return [];
    const idsLote = lotes.map((l) => l.id);

    const campanias = await this.campaniaRepo
      .createQueryBuilder("c")
      .leftJoinAndSelect("c.cultivo", "cultivo")
      .leftJoinAndSelect("c.variedad", "variedad")
      .where("c.id_lote IN (:...idsLote)", { idsLote })
      .andWhere("c.campania = :per", { per })
      .getMany();
    const porLote = new Map<number, Campania[]>();
    for (const c of campanias) {
      const arr = porLote.get(c.idLote) ?? [];
      arr.push(c);
      porLote.set(c.idLote, arr);
    }
    const idsCampania = campanias.map((c) => c.id);
    const ultimos = new Map<number, MonitoreoLote>();
    const totales = new Map<number, number>();
    if (idsCampania.length > 0) {
      const mons = await this.monitoreoRepo
        .createQueryBuilder("m")
        .where("m.id_campania IN (:...idsCampania)", { idsCampania })
        .andWhere("m.activo = true")
        .orderBy("m.fecha", "DESC")
        .addOrderBy("m.hora", "DESC")
        .addOrderBy("m.id", "DESC")
        .getMany();
      for (const m of mons) {
        totales.set(m.idCampania, (totales.get(m.idCampania) ?? 0) + 1);
        if (!ultimos.has(m.idCampania)) ultimos.set(m.idCampania, m);
      }
    }

    const filas: CoberturaLote[] = lotes.map((l) => {
      const prods = porLote.get(l.id) ?? [];
      let ultimo: MonitoreoLote | null = null;
      let total = 0;
      for (const p of prods) {
        total += totales.get(p.id) ?? 0;
        const u = ultimos.get(p.id);
        if (
          u &&
          (!ultimo ||
            u.fecha > ultimo.fecha ||
            (u.fecha === ultimo.fecha && u.hora >= ultimo.hora))
        ) {
          ultimo = u;
        }
      }
      return {
        idLote: l.id,
        lote: l.descripcion ?? null,
        campo: l.campo?.nombre ?? null,
        idEmpresa: l.idEmpresa,
        empresa: l.empresa?.nombre ?? null,
        periodo: per,
        ultimoMonitoreo: ultimo
          ? {
              id: (ultimo as MonitoreoLote).id,
              fecha: (ultimo as MonitoreoLote).fecha,
              hora: (ultimo as MonitoreoLote).hora,
            }
          : null,
        totalMonitoreos: total,
      };
    });
    filas.sort((a, b) => {
      if (!a.ultimoMonitoreo && !b.ultimoMonitoreo) return 0;
      if (!a.ultimoMonitoreo) return -1;
      if (!b.ultimoMonitoreo) return 1;
      if (a.ultimoMonitoreo.fecha !== b.ultimoMonitoreo.fecha)
        return a.ultimoMonitoreo.fecha < b.ultimoMonitoreo.fecha ? -1 : 1;
      return a.ultimoMonitoreo.hora < b.ultimoMonitoreo.hora ? -1 : 1;
    });
    return filas;
  }

  // ---------------------------------------------------------------------------
  // Transcripción suelta (spike C): lote ya elegido, solo devuelve el texto
  // ---------------------------------------------------------------------------
  /**
   * Transcribe un audio sin guardar nada (el llamador crea el monitoreo
   * después). Reutiliza el proveedor configurado (stub|groq|openai).
   */
  async transcribirAudio(
    buffer: Buffer,
    nombreOriginal: string,
    mimeType: string,
  ): Promise<{ texto: string }> {
    const { texto } = await this.transcripcion.transcribir(
      buffer,
      nombreOriginal,
      mimeType,
    );
    return { texto };
  }

  // ---------------------------------------------------------------------------
  // Audio libre (spike A): transcribir + resolver lote → borrador
  // ---------------------------------------------------------------------------
  /**
   * Sube el audio a Spaces (si está configurado), lo transcribe y resuelve el
   * lote dentro del scope del asesor en el período actual. Si la resolución es
   * única crea el monitoreo en `borrador`; si no, devuelve el texto + los
   * candidatos para que la app complete los datos.
   */
  async crearDesdeAudio(
    user: any,
    buffer: Buffer,
    nombreOriginal: string,
    mimeType: string,
    opts: { fecha?: string; hora?: string } = {},
  ): Promise<DesdeAudioResultado> {
    const per = periodoActual();

    const lotes = await this.lotesEnScope(user);
    let texto: string | null = null;
    let candidatos: ReturnType<MonitoreosService["rankearLotes"]> = [];
    let unico = false;
    let elegido: (typeof candidatos)[number] | undefined = undefined;

    // 1) Parakeet local + hotwords del alcance (sin costo): si resuelve el
    //    lote único manda directo y no se paga Whisper. Si no resuelve pero
    //    trae candidatos, su texto compite contra el fallback de Whisper y
    //    se guarda el mejor según la identificación que sugiere cada uno
    //    (ver compararEvaluacionesVoz). Sin binario/modelo en el server se
    //    saltea solo y manda Whisper.
    let parakeetRes: {
      texto: string;
      candidatos: typeof candidatos;
      res: ReturnType<MonitoreosService["resolverCandidatos"]>;
      evaluacion: EvaluacionVoz;
      ms: number;
    } | null = null;
    let nombresIdentificacion: string[] = [];
    let terminosContenido: string[] = [];
    if (this.parakeet.disponible()) {
      try {
        const { hotwords, identificacion, contenido } =
          await this.hotwordsContexto(user, lotes);
        nombresIdentificacion = identificacion;
        terminosContenido = contenido;
        const tParakeet = Date.now();
        const r = await this.parakeet.transcribir(
          buffer,
          nombreOriginal,
          hotwords,
        );
        const msParakeet = Date.now() - tParakeet;
        const rankP = this.rankearLotes(r.texto, lotes).slice(0, 5);
        const resP = this.resolverCandidatos(rankP);
        const evaluacion = this.evaluarVoz(
          r.texto,
          rankP,
          resP,
          identificacion,
          contenido,
        );
        parakeetRes = {
          texto: r.texto,
          candidatos: rankP,
          res: resP,
          evaluacion,
          ms: msParakeet,
        };
        const suficiente = parakeetSuficiente(evaluacion);
        this.logger.log(
          `[voz:parakeet] unico=${resP.unico} puntaje=${evaluacion.puntajeTop} margen=${evaluacion.margen} exactoId=${evaluacion.exactoId ? 1 : 0} candidatos=${rankP.length} saltaWhisper=${suficiente ? 1 : 0} texto="${r.texto.slice(0, 120)}"`,
        );
        if (suficiente && resP.elegido) {
          texto = r.texto;
          candidatos = rankP;
          unico = resP.unico;
          elegido = resP.elegido;
        }
      } catch (e) {
        this.logger.warn(
          `Parakeet no disponible/falló, sigo con Whisper: ${(e as Error).message}`,
        );
      }
    }

    // 2) Whisper (fallback): proveedor configurado (Groq large-v3 por
    //    defecto). Si Parakeet trajo sugerencias, se comparan ambas
    //    evaluaciones y gana el texto mejor identificado (empate: Whisper,
    //    que suele dar mejor cuerpo de texto). Si Whisper falla y hay texto
    //    de Parakeet, se rescata ese antes que perder la nota.
    // Comparación pendiente de persistir como medición de producción (solo
    // si corrieron ambos motores): sirve para calibrar umbrales con datos
    // de tráfico real, no solo con el laboratorio.
    let comparacionPendiente: {
      parakeetTexto: string;
      parakeetMs: number;
      parakeetResuelto: boolean;
      parakeetIdLote: number | null;
      parakeetPuntaje: number;
      whisperTexto: string;
      whisperMs: number;
      whisperResuelto: boolean;
      whisperIdLote: number | null;
      whisperPuntaje: number;
    } | null = null;
    if (texto == null) {
      try {
        const prompt = await this.promptContexto(user, lotes);
        const tWhisper = Date.now();
        const textoWhisper = (
          await this.transcripcion.transcribir(
            buffer,
            nombreOriginal,
            mimeType,
            undefined,
            prompt,
          )
        ).texto;
        const msWhisper = Date.now() - tWhisper;
        const rankW = this.rankearLotes(textoWhisper, lotes).slice(0, 5);
        const resW = this.resolverCandidatos(rankW);
        const evaluacionW = this.evaluarVoz(
          textoWhisper,
          rankW,
          resW,
          nombresIdentificacion,
          terminosContenido,
        );
        this.logger.log(
          `[voz:whisper] unico=${resW.unico} puntaje=${evaluacionW.puntajeTop} margen=${evaluacionW.margen} exactoId=${evaluacionW.exactoId ? 1 : 0} candidatos=${rankW.length} texto="${textoWhisper.slice(0, 120)}"`,
        );
        if (parakeetRes) {
          comparacionPendiente = {
            parakeetTexto: parakeetRes.texto,
            parakeetMs: parakeetRes.ms,
            parakeetResuelto: parakeetRes.res.unico,
            parakeetIdLote: parakeetRes.res.elegido?.lote.id ?? null,
            parakeetPuntaje: parakeetRes.evaluacion.puntajeTop,
            whisperTexto: textoWhisper,
            whisperMs: msWhisper,
            whisperResuelto: resW.unico,
            whisperIdLote: resW.elegido?.lote.id ?? null,
            whisperPuntaje: evaluacionW.puntajeTop,
          };
        }
        const ganaParakeet =
          parakeetRes != null &&
          parakeetRes.candidatos.length > 0 &&
          compararEvaluacionesVoz(parakeetRes.evaluacion, evaluacionW) > 0;
        if (parakeetRes != null && parakeetRes.candidatos.length > 0) {
          this.logger.log(
            `[voz:comparacion] gana=${ganaParakeet ? "parakeet" : "whisper"} parakeet=${JSON.stringify(parakeetRes.evaluacion)} whisper=${JSON.stringify(evaluacionW)}`,
          );
        }
        if (ganaParakeet && parakeetRes) {
          texto = parakeetRes.texto;
          candidatos = parakeetRes.candidatos;
          unico = parakeetRes.res.unico;
          elegido = parakeetRes.res.elegido;
        } else {
          texto = textoWhisper;
          candidatos = rankW;
          unico = resW.unico;
          elegido = resW.elegido;
        }
      } catch (e) {
        if (parakeetRes) {
          this.logger.warn(
            `Whisper falló, rescato el texto de Parakeet: ${(e as Error).message}`,
          );
          texto = parakeetRes.texto;
          candidatos = parakeetRes.candidatos;
          unico = parakeetRes.res.unico;
          elegido = parakeetRes.res.elegido;
        } else {
          throw e;
        }
      }
    }

    // El audio se sube a Spaces recién después de transcribir bien: si la
    // transcripción falla no quedan objetos huérfanos en el bucket.
    let audioUrl: string | null = null;
    try {
      const ext = (nombreOriginal.split(".").pop() ?? "m4a").toLowerCase();
      const key = this.spaces.generarKeyAudio(ext);
      audioUrl = await this.spaces.subirAudio(
        key,
        buffer,
        mimeType || "audio/m4a",
      );
    } catch (e) {
      // Sin Spaces configurado (o fallo de subida) se sigue sin audio_url.
      this.logger.warn(`Audio sin subir a Spaces: ${(e as Error).message}`);
    }
    this.logger.log(
      `[voz] texto="${texto.slice(0, 120)}" candidatos=${JSON.stringify(
        candidatos.map((c) => ({
          lote: c.lote.descripcion,
          empresa: c.lote.empresa?.nombre,
          puntaje: c.puntaje,
          empresaPts: c.empresaPts,
          ex: c.loteExacto ? 1 : 0,
        })),
      )} unico=${unico}`,
    );

    const fecha =
      opts.fecha && /^\d{4}-\d{2}-\d{2}$/.test(opts.fecha)
        ? opts.fecha
        : new Date().toISOString().slice(0, 10);
    let hora = opts.hora ?? new Date().toTimeString().slice(0, 5);
    if (/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(hora)) {
      hora = hora.length === 5 ? `${hora}:00` : hora;
    } else {
      hora = new Date().toTimeString().slice(0, 8);
    }

    const aCobertura = (l: Lote): CoberturaLote => ({
      idLote: l.id,
      lote: l.descripcion ?? null,
      campo: l.campo?.nombre ?? null,
      idEmpresa: l.idEmpresa,
      empresa: l.empresa?.nombre ?? null,
      periodo: per,
      ultimoMonitoreo: null,
      totalMonitoreos: 0,
    });

    // Resolución: lote único + producción única → idCampania.
    // En cualquier otro caso se guarda igual con idCampania NULL para
    // resolver después (la web lo muestra, el móvil lo resuelve).
    let idCampania: number | null = null;
    let producciones:
      | { id: number; cultivo: string | null; variedad: string | null }[]
      | undefined;
    if (unico && elegido) {
      const prods = await this.campaniaRepo.find({
        where: { idLote: elegido.lote.id, campania: per },
        relations: { cultivo: true, variedad: true },
      });
      const activas = prods.filter((p) => p.cultivo);
      if (activas.length === 1) {
        idCampania = activas[0].id;
      } else if (activas.length > 1) {
        producciones = activas.map((p) => ({
          id: p.id,
          cultivo: p.cultivo?.nombre ?? null,
          variedad: p.variedad?.nombre ?? null,
        }));
      }
    }

    // Contenido: divide diagnóstico/observaciones por palabras clave y
    // extrae líneas de prescripción si el audio la pide (prescribir/aplicar).
    const secciones = this.contenido.dividirSecciones(texto);
    const { lineas } = await this.contenido.extraerLineas(texto, user);

    const monitoreo = this.monitoreoRepo.create({
      idCampania,
      fecha,
      hora,
      diagnostico:
        idCampania != null && unico && elegido
          ? extraerObservacion(secciones.diagnostico, elegido.lote)
          : secciones.diagnostico,
      observaciones: secciones.observaciones,
      prescripcionSugerida: lineas.length > 0 ? lineas : null,
      creadoPorUid: user.firebaseUid ?? user.id ?? null,
      activo: true,
      estado: "borrador",
      origen: "audio_libre",
      transcripcionEstado: "a_revisar",
      audioUrl,
    });
    const creado = await this.monitoreoRepo.save(monitoreo);
    // Medición de producción (best-effort): si fallan las columnas de la
    // 055, se pierde solo la medición, nunca la nota ya guardada.
    if (comparacionPendiente) {
      try {
        await this.medicionRepo.save(
          this.medicionRepo.create({
            idUsuario: creado.creadoPorUid ?? null,
            origen: "produccion",
            idMonitoreo: creado.id,
            textoEsperado: null,
            whisperTexto: comparacionPendiente.whisperTexto,
            whisperMs: comparacionPendiente.whisperMs,
            whisperResuelto: comparacionPendiente.whisperResuelto,
            whisperIdLote: comparacionPendiente.whisperIdLote,
            whisperPuntaje: comparacionPendiente.whisperPuntaje,
            werWhisper: null,
            parakeetTexto: comparacionPendiente.parakeetTexto,
            parakeetMs: comparacionPendiente.parakeetMs,
            parakeetResuelto: comparacionPendiente.parakeetResuelto,
            parakeetIdLote: comparacionPendiente.parakeetIdLote,
            parakeetPuntaje: comparacionPendiente.parakeetPuntaje,
            werParakeet: null,
          }),
        );
      } catch (e) {
        this.logger.warn(
          `Medición de producción no guardada: ${(e as Error).message}`,
        );
      }
    }
    return {
      creado,
      texto,
      diagnostico: creado.diagnostico,
      observaciones: creado.observaciones,
      periodo: per,
      candidatos:
        idCampania == null
          ? candidatos.map((c) => aCobertura(c.lote))
          : undefined,
      producciones,
      audioUrl,
    };
  }

  /** Lotes del scope del usuario (mismo criterio que aplicarScope). */
  private async lotesEnScope(user: any): Promise<Lote[]> {
    const isAdmin = user.roles?.includes(Roles.SYS_ADMIN);
    const userEmpresas: number[] = (user.idEmpresas || []).map((e: any) =>
      Number(e),
    );
    const qb = this.loteRepo
      .createQueryBuilder("l")
      .leftJoinAndSelect("l.campo", "campo")
      .leftJoinAndSelect("l.empresa", "empresa")
      .where("l.activo = true");
    if (!isAdmin) {
      if (userEmpresas.length === 0) return [];
      qb.andWhere("l.id_empresa IN (:...ids)", { ids: userEmpresas });
    }
    qb.orderBy("l.id", "ASC");
    return qb.getMany();
  }

  /**
   * Prompt contextual para Whisper con el vocabulario del ámbito del asesor:
   * productores, campos, lotes (+alias) e insumos. No es una lista cerrada:
   * solo sesga el reconocimiento hacia esos nombres propios. A futuro se
   * puede nutrir con malezas/pestes frecuentes corregidas por productor.
   */
  private async listasContexto(
    user: any,
    lotes: Lote[],
  ): Promise<{
    productores: string[];
    campos: string[];
    nombresLotes: string[];
    insumos: string[];
    malezas: string[];
    frecuentes: string[];
  }> {
    const unicos = (vals: (string | null | undefined)[]): string[] =>
      Array.from(
        new Set(vals.map((v) => v?.trim()).filter((v): v is string => !!v)),
      );
    const productores = unicos(lotes.map((l) => l.empresa?.nombre));
    const campos = unicos(lotes.map((l) => l.campo?.nombre));
    const nombresLotes = unicos([
      ...lotes.map((l) => l.descripcion),
      ...lotes.flatMap((l) => l.alias ?? []),
    ]);
    const insumos = await this.contenido.nombresInsumos(user);
    const malezas = await this.nombresMalezas();
    // Memoria externa por asesor: términos frecuentes de SUS monitoreos ya
    // confirmados (malezas, plagas, nombres que usa). Acotado por el recorte
    // del prompt: no crece sin límite y nunca desplaza al catálogo.
    const excluir = new Set(
      [...productores, ...campos, ...nombresLotes, ...insumos, ...malezas].map(
        (s) => s.toLowerCase(),
      ),
    );
    const frecuentes = await this.terminosFrecuentes(user, excluir);
    return { productores, campos, nombresLotes, insumos, malezas, frecuentes };
  }

  private async promptContexto(user: any, lotes: Lote[]): Promise<string> {
    const { productores, campos, nombresLotes, insumos, malezas, frecuentes } =
      await this.listasContexto(user, lotes);
    // Intercalado por secciones: con catálogos grandes, el join secuencial
    // dejaba los lotes (y todo lo que seguía) fuera del tope de 896 bytes de
    // Groq. Round-robin hasta el presupuesto para que entren productores,
    // campos, lotes, malezas/pestes, insumos y frecuentes.
    const secciones = [
      { titulo: "Productores", nombres: productores },
      { titulo: "Campos", nombres: campos },
      { titulo: "Lotes", nombres: nombresLotes },
      { titulo: "Malezas y pestes", nombres: malezas },
      { titulo: "Insumos", nombres: insumos },
      { titulo: "Términos frecuentes", nombres: frecuentes },
    ].filter((s) => s.nombres.length > 0);
    const elegidos: string[][] = secciones.map(() => []);
    const idx = secciones.map(() => 0);
    const agotada = secciones.map(() => false);
    const costo = (): number =>
      secciones.reduce(
        (s, sec, i) =>
          s +
          (elegidos[i].length
            ? `${sec.titulo}: ${elegidos[i].join(", ")}.`.length + 1
            : 0),
        0,
      );
    const PRESUPUESTO = 880;
    let hay = true;
    while (hay) {
      hay = false;
      for (let i = 0; i < secciones.length; i++) {
        if (agotada[i] || idx[i] >= secciones[i].nombres.length) continue;
        hay = true;
        elegidos[i].push(secciones[i].nombres[idx[i]]);
        if (costo() > PRESUPUESTO) {
          elegidos[i].pop();
          agotada[i] = true;
        } else {
          idx[i]++;
          if (idx[i] >= secciones[i].nombres.length) agotada[i] = true;
        }
      }
    }
    return secciones
      .map((sec, i) =>
        elegidos[i].length ? `${sec.titulo}: ${elegidos[i].join(", ")}.` : "",
      )
      .filter(Boolean)
      .join(" ")
      .slice(0, 896);
  }

  /**
   * Hotwords para Parakeet: todo el diccionario del alcance (productores,
   * campos, lotes+alias, malezas/pestes, insumos y frecuentes del asesor),
   * sin el tope de 896 bytes del prompt de Whisper.
   */
  private async hotwordsContexto(
    user: any,
    lotes: Lote[],
  ): Promise<{
    hotwords: string[];
    identificacion: string[];
    contenido: string[];
  }> {
    const l = await this.listasContexto(user, lotes);
    // Frases completas + unigramas: quien dicta dice "Hermelinda" (una
    // palabra del campo "Ermelinda Perlo"), no la frase entera, y el
    // hotword de frase no dispara en ese caso. Verificado en laboratorio:
    // con unigramas, Parakeet rescata nombres que con solo frases no.
    const hotwords = expandirHotwords([
      ...l.productores,
      ...l.campos,
      ...l.nombresLotes,
      ...l.malezas,
      ...l.insumos,
      ...l.frecuentes,
    ]);
    // Palabras de identificación (productor/campo/lote) para el gate de
    // aceptación: un insumo o una maleza mencionados no prueban que el
    // lote se haya entendido bien.
    const identificacion = Array.from(
      new Set(
        [...l.productores, ...l.campos, ...l.nombresLotes].flatMap((n) =>
          palabras(normalizar(n)).filter((w) => w.length >= 4),
        ),
      ),
    );
    // Términos de contenido (malezas/insumos/frecuentes) para desempatar
    // textos en la comparación Parakeet vs Whisper.
    const contenido = Array.from(
      new Set([...l.malezas, ...l.insumos, ...l.frecuentes]),
    );
    return { hotwords, identificacion, contenido };
  }

  /** ¿El texto contiene tal cual algún nombre del catálogo? */
  private contieneNombreExacto(texto: string, nombres: string[]): boolean {
    const norm = normalizar(texto);
    return nombres.some((n) => menciona(norm, normalizar(n)));
  }

  /**
   * Métricas de identificación de un texto transcripto, para comparar
   * Parakeet vs Whisper cuando ninguno resuelve único: puntaje del mejor
   * candidato, margen sobre el segundo, nombre exacto de identificación y
   * términos de contenido del catálogo reconocidos.
   */
  private evaluarVoz(
    texto: string,
    candidatos: ReturnType<MonitoreosService["rankearLotes"]>,
    res: ReturnType<MonitoreosService["resolverCandidatos"]>,
    identificacion: string[],
    contenido: string[],
  ): EvaluacionVoz {
    const mejor = candidatos[0];
    const segundo = candidatos[1];
    const elegido = res.elegido ?? mejor;
    return {
      unico: res.unico,
      puntajeTop: mejor?.puntaje ?? 0,
      margen: mejor ? mejor.puntaje - (segundo?.puntaje ?? 0) : 0,
      // Exacto estricto o fonético de token completo: "Hermelinda" cuenta
      // para "Ermelinda" (h muda), pero "Melinda" no (falta la sílaba).
      exactoId:
        this.contieneNombreExacto(texto, identificacion) ||
        tieneMencionFonetica(texto, identificacion),
      loteExacto: !!(elegido?.loteExacto ?? mejor?.loteExacto),
      loteSubstring: !!(elegido?.loteSubstring ?? mejor?.loteSubstring),
      empresaPts: elegido?.empresaPts ?? mejor?.empresaPts ?? 0,
      contenidoExacto: contarContenidoExacto(texto, contenido),
    };
  }

  /** Nombres del catálogo global de malezas/pestes, para el prompt. */
  private async nombresMalezas(): Promise<string[]> {
    try {
      const items = await this.malezaPesteRepo.find({
        where: { activo: true },
        order: { nombre: "ASC" },
      });
      return items.map((i) => i.nombre).filter((n): n is string => !!n);
    } catch {
      return [];
    }
  }

  /**
   * Palabras más frecuentes en los monitoreos confirmados del propio asesor
   * (memoria externa para el prompt). Tope: últimos 100 registros, 40 términos.
   */
  private async terminosFrecuentes(
    user: any,
    excluir: Set<string>,
  ): Promise<string[]> {
    const uid = user?.firebaseUid ?? user?.id;
    if (!uid) return [];
    try {
      const recientes = await this.monitoreoRepo.find({
        where: { creadoPorUid: String(uid), activo: true },
        order: { fecha: "DESC", hora: "DESC" },
        take: 100,
      });
      const stop = new Set([
        "para",
        "por",
        "con",
        "una",
        "uno",
        "unos",
        "unas",
        "los",
        "las",
        "del",
        "en",
        "de",
        "y",
        "o",
        "se",
        "su",
        "al",
        "lo",
        "como",
        "más",
        "pero",
        "sin",
        "sobre",
        "entre",
        "hasta",
        "desde",
        "donde",
        "cuando",
        "esto",
        "esta",
        "este",
        "hay",
        "tiene",
        "tienen",
        "está",
        "están",
      ]);
      const conteo = new Map<string, { veces: number; forma: string }>();
      for (const m of recientes) {
        const texto = `${m.diagnostico ?? ""} ${m.observaciones ?? ""}`;
        for (const cruda of texto.split(/[\s,.;:()]+/)) {
          const forma = cruda.trim();
          if (forma.length < 4 || !/[a-záéíóúñ]/i.test(forma)) continue;
          const clave = forma.toLowerCase();
          if (stop.has(clave) || excluir.has(clave)) continue;
          const actual = conteo.get(clave);
          if (actual) actual.veces++;
          else conteo.set(clave, { veces: 1, forma });
        }
      }
      return Array.from(conteo.values())
        .filter((t) => t.veces >= 2)
        .sort((a, b) => b.veces - a.veces)
        .slice(0, 40)
        .map((t) => t.forma);
    } catch {
      return [];
    }
  }

  /**
   * Decisión de resolución a partir del ranking (dinámica según lo que sí
   * se identificó):
   *  - Menciono exacta única de lote con señal de productor → resuelve.
   *  - Si no, primer puesto con puntaje ≥5 y margen >0, con señal de
   *    productor O con el lote exacto liderando (el campo parcial/combinado
   *    puede desempatar lotes duplicados sin productor mencionado).
   *  - Empates (mismo nombre y puntaje en varios lotes) → manual.
   */
  private resolverCandidatos(
    candidatos: {
      lote: Lote;
      puntaje: number;
      empresaPts: number;
      loteExacto: boolean;
      loteSubstring: boolean;
    }[],
  ): {
    unico: boolean;
    elegido: (typeof candidatos)[number] | undefined;
  } {
    if (candidatos.length === 0) return { unico: false, elegido: undefined };
    const mejor = candidatos[0];
    const exactosConEmpresa = candidatos.filter(
      (c) => c.loteExacto && c.empresaPts >= 1.5,
    );
    const margen =
      candidatos.length > 1 ? mejor.puntaje - candidatos[1].puntaje : Infinity;
    // Substring fuerte único: el nombre del lote (≥6 caracteres completos o
    // colapsados) aparece contenido en el dictado y lidera con margen ≥3.
    // Cubre transcripciones partidas ("Lote Accatoli" → "Flote acá Toli")
    // sin productor mencionado, donde el puntaje solo no llega a 5.
    const substringFuerte =
      mejor.loteSubstring && mejor.puntaje >= 4 && margen >= 3;
    const unico =
      exactosConEmpresa.length === 1 ||
      substringFuerte ||
      (mejor.puntaje >= 5 &&
        margen > 0 &&
        (mejor.empresaPts >= 1.5 || mejor.loteExacto));
    return {
      unico,
      elegido: exactosConEmpresa.length === 1 ? exactosConEmpresa[0] : mejor,
    };
  }

  /**
   * Identificación de productor/lote/campo desde un texto ya transcripto
   * (laboratorio y métricas). No persiste nada.
   */
  async identificarLote(
    texto: string,
    user: any,
  ): Promise<{
    resuelto: boolean;
    idLote: number | null;
    lote: string | null;
    productor: string | null;
    campo: string | null;
    puntaje: number;
    candidatos: {
      idLote: number;
      lote: string | null;
      productor: string | null;
      campo: string | null;
      puntaje: number;
      exacto: boolean;
    }[];
  }> {
    const lotes = await this.lotesEnScope(user);
    const candidatos = this.rankearLotes(texto, lotes).slice(0, 5);
    const { unico, elegido } = this.resolverCandidatos(candidatos);
    return {
      resuelto: unico && !!elegido,
      idLote: elegido?.lote.id ?? null,
      lote: elegido?.lote.descripcion ?? null,
      productor: elegido?.lote.empresa?.nombre ?? null,
      campo: elegido?.lote.campo?.nombre ?? null,
      puntaje: elegido?.puntaje ?? 0,
      candidatos: candidatos.map((c) => ({
        idLote: c.lote.id,
        lote: c.lote.descripcion ?? null,
        productor: c.lote.empresa?.nombre ?? null,
        campo: c.lote.campo?.nombre ?? null,
        puntaje: c.puntaje,
        exacto: c.loteExacto,
      })),
    };
  }

  /** Prompt contextual de Whisper para el alcance del usuario (laboratorio ASR). */
  async promptContextoParaUsuario(user: any): Promise<string> {
    const lotes = await this.lotesEnScope(user);
    return this.promptContexto(user, lotes);
  }

  /** Hotwords de Parakeet para el alcance del usuario (laboratorio ASR). */
  async hotwordsParaUsuario(user: any): Promise<{
    hotwords: string[];
    identificacion: string[];
    contenido: string[];
  }> {
    const lotes = await this.lotesEnScope(user);
    return this.hotwordsContexto(user, lotes);
  }

  /**
   * Heurística con tolerancia a errores de transcripción ("Lissandro"→
   * "Lisandro", "Lotte"→"Lote", "Catoli"→"Acatoli"): puntúa por similitud
   * de palabras (Levenshtein) en empresa (máx 3), lote (máx 5) y campo
   * (máx 2, más bonus combinado 1: el máximo total es 11, no 10).
   * La resolución exige señal de empresa (≥1.5, evita asignar el lote a otro
   * productor) y o bien mención exacta única o bien primer puesto con margen.
   */
  private rankearLotes(
    texto: string,
    lotes: Lote[],
  ): {
    lote: Lote;
    puntaje: number;
    empresaPts: number;
    loteExacto: boolean;
    loteSubstring: boolean;
  }[] {
    const norm = normalizar(texto);
    if (!norm) return [];
    const rankeados = lotes
      .map((lote) => ({ lote, ...puntuarLote(norm, lote) }))
      .filter((r) => r.puntaje > 0);
    rankeados.sort((a, b) => b.puntaje - a.puntaje);
    return rankeados;
  }
  // ---------------------------------------------------------------------------
  // Helpers de scope (mismo patrón que campanias: sys-admin todo, resto sus empresas)
  // ---------------------------------------------------------------------------
  private aplicarScope(qb: any, user: any, filters: FindMonitoreosFilters) {
    const isAdmin = user.roles?.includes(Roles.SYS_ADMIN);
    const userEmpresas: number[] = (user.idEmpresas || []).map((e: any) =>
      Number(e),
    );
    // Borradores propios sin producción (lote a resolver): siempre visibles
    // para su creador, aunque el JOIN a lote sea NULL.
    const uid = String(user.firebaseUid ?? user.id ?? "");
    const propioSinProduccion = uid
      ? "OR (m.id_campania IS NULL AND m.creado_por_uid = :uidCreador)"
      : "";

    if (filters.empresaIds && filters.empresaIds.length > 0) {
      const ids = isAdmin
        ? filters.empresaIds
        : filters.empresaIds.filter((id) => userEmpresas.includes(id));
      if (ids.length === 0) {
        qb.andWhere("1 = 0");
        return;
      }
      qb.andWhere(`(lote.id_empresa IN (:...ids) ${propioSinProduccion})`, {
        ids,
        uidCreador: uid,
      });
    } else if (filters.currentEmpresaId) {
      const id = Number(filters.currentEmpresaId);
      if (!isAdmin && !userEmpresas.includes(id)) {
        qb.andWhere("1 = 0");
        return;
      }
      qb.andWhere(`(lote.id_empresa = :empresaId ${propioSinProduccion})`, {
        empresaId: id,
        uidCreador: uid,
      });
    } else if (!isAdmin) {
      if (userEmpresas.length === 0) {
        qb.andWhere("1 = 0");
        return;
      }
      qb.andWhere(`(lote.id_empresa IN (:...ids) ${propioSinProduccion})`, {
        ids: userEmpresas,
        uidCreador: uid,
      });
    }
  }

  private async campaniaOrThrow(idCampania: number): Promise<Campania> {
    const campania = await this.campaniaRepo.findOne({
      where: { id: idCampania },
      relations: { lote: true },
    });
    if (!campania) throw new NotFoundException("Producción no encontrada");
    return campania;
  }

  private async assertCampaniaAcceso(
    campania: Campania | null,
    user: any,
  ): Promise<void> {
    const isAdmin = user.roles?.includes(Roles.SYS_ADMIN);
    if (isAdmin) return;
    const userEmpresas: number[] = (user.idEmpresas || []).map((e: any) =>
      Number(e),
    );
    const idEmpresa = campania?.lote?.idEmpresa;
    if (!campania || idEmpresa == null || !userEmpresas.includes(idEmpresa)) {
      throw new ForbiddenException("No tiene permisos sobre esta producción");
    }
  }
}

/**
 * Período de monitoreo vigente (abr–mar), espejo server de
 * `campaniaMonitoreoActual` del móvil. Ej: oct-2026 → "26/27".
 */
export function periodoActual(fecha: Date = new Date()): string {
  const anio = fecha.getFullYear();
  const y = fecha.getMonth() >= 3 ? anio : anio - 1;
  return `${String(y % 100).padStart(2, "0")}/${String((y + 1) % 100).padStart(2, "0")}`;
}

/** Minúsculas sin tildes ni signos, para matcheo de nombres por voz. */
export function normalizar(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9ñ ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Distancia de edición (para tolerar errores de transcripción). */
export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = cur;
  }
  return prev[b.length];
}

/** Similitud 0..1 entre dos palabras. */ export function similitud(
  a: string,
  b: string,
): number {
  if (a === b) return 1;
  const max = Math.max(a.length, b.length);
  if (max === 0) return 1;
  return 1 - levenshtein(a, b) / max;
}

/** Palabras útiles para matcheo (sin muletillas de dictado ni 1 letra). */
export function palabras(s: string): string[] {
  const ignorar = new Set([
    "lote",
    "lotes",
    "lotte",
    "lotea",
    "campo",
    "productor",
    "productora",
    "establecimiento",
    "el",
    "la",
    "los",
    "las",
    "de",
    "del",
    "en",
  ]);
  return s.split(" ").filter((w) => {
    if (/^\d+$/.test(w)) return true;
    return w.length >= 3 && !ignorar.has(w);
  });
}

/** Escapa un literal para usarlo en RegExp. */
export function escaparRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * ¿El nombre aparece como palabra(s) completa(s) en el texto? Evita que
 * "este" matchee dentro de "estela": se exige borde de palabra.
 */
export function menciona(norm: string, nombre: string): boolean {
  const n = nombre.trim();
  if (n.length < 3) return false;
  return new RegExp(`\\b${escaparRegex(n)}\\b`).test(norm);
}

/**
 * Puntaje de un lote contra el texto normalizado (exportado para probar).
 * Empresa: promedio de mejor similitud por palabra (≥0.85→3, ≥0.7→1.5).
 * Lote (descripción + alias): mención exacta (5), substring largo (4),
 * mejor palabra (≥0.85→4, ≥0.7→2), nº ("lote 7"→2).
 * Campo: mención exacta (2) o parcial/fuzzy (1); con un solo lote en ese
 * campo alcanza para resolver, con varios va a resolución manual. Bonus
 * combinado +1 si el campo suma y el lote es fuerte (≥4): máximo total
 * 3 + 5 + 2 + 1 = 11 (ej. #63: "Blanch" exacto suma 11, "Blancho" parcial 10).
 *
 * Palabras comunes del dictado excluidas del match fuzzy de lote: sin esto,
 * "esto" ≈ "Este" (2 pts) supera al campo parcial mencionado (#73).
 */
const STOP_LOTE = new Set([
  "esto",
  "esta",
  "este",
  "ese",
  "esa",
  "eso",
  "aquel",
  "aquella",
  "hay",
  "con",
  "para",
  "por",
  "una",
  "uno",
  "unos",
  "unas",
  "los",
  "las",
  "del",
  "en",
  "es",
  "se",
  "su",
  "al",
  "lo",
  "como",
  "mas",
  "pero",
  "sin",
  "sobre",
  "entre",
  "hasta",
  "desde",
  "donde",
  "cuando",
  "tambien",
  "muy",
  "bien",
  "nada",
  "algo",
  "todo",
  "toda",
  "otro",
  "otra",
  "veo",
  "ver",
  "lote",
  "campo",
  "productor",
]);

/**
 * Nombres ambiguos (demostrativos/direccionales que también son nombres de
 * lote o campo): sueltos en el dictado valen poco ("este lote está bueno",
 * "al norte del campo"); precedidos por "lote/campo" en la frase siguiente
 * ("lote Este", "campo Norte") sí cuentan como mención exacta.
 */
const AMBIGUOS = new Set([
  "este",
  "esta",
  "esto",
  "ese",
  "esa",
  "eso",
  "aquel",
  "aquella",
  "norte",
  "sur",
  "oeste",
  "entrada",
  "salida",
  "centro",
]);
const CONTEXTO_LOTE = new Set([
  "lote",
  "lotes",
  "lotte",
  "potrero",
  "parcela",
  "sector",
]);
const CONTEXTO_CAMPO = new Set(["campo", "potrero", "establecimiento"]);

export function puntuarLote(
  norm: string,
  lote: {
    descripcion?: string | null;
    alias?: string[] | null;
    empresa?: { nombre?: string | null } | null;
    campo?: { nombre?: string | null } | null;
  },
): {
  puntaje: number;
  empresaPts: number;
  loteExacto: boolean;
  loteSubstring: boolean;
} {
  const tokens = palabras(norm);
  const mejorPalabra = (nombre: string, toks: string[] = tokens): number => {
    const ws = palabras(nombre);
    if (ws.length === 0 || toks.length === 0) return 0;
    let suma = 0;
    for (const w of ws) {
      let mejor = 0;
      for (const t of toks) mejor = Math.max(mejor, similitud(w, t));
      suma += mejor;
    }
    return suma / ws.length;
  };

  const empresaSim = mejorPalabra(normalizar(lote.empresa?.nombre ?? ""));
  const empresaPts = empresaSim >= 0.85 ? 3 : empresaSim >= 0.7 ? 1.5 : 0;

  let lotePts = 0;
  let loteExacto = false;
  let loteSubstring = false;
  const nombres = [
    normalizar(lote.descripcion ?? ""),
    ...(lote.alias ?? []).map((a) => normalizar(a)).filter(Boolean),
  ].filter((n) => n.length >= 3);
  const sinEspacios = (s: string) => s.replace(/ /g, "");
  const colapsar = (s: string) => s.replace(/(.)\1+/g, "$1");
  /** ¿El nombre va precedido por su palabra de contexto ("lote Este")? */
  const tieneContexto = (nombre: string, contextos: Set<string>): boolean => {
    const ws = palabras(nombre);
    if (ws.length !== 1) return true;
    const crudos = norm.split(" ").filter(Boolean);
    const idx = crudos.indexOf(ws[0]);
    // Ventana de 3 palabras previas: "lote veloto oeste" (calificador entre
    // la palabra de contexto y el nombre) también cuenta como contextual.
    return (
      idx > 0 &&
      crudos.slice(Math.max(0, idx - 3), idx).some((t) => contextos.has(t))
    );
  };
  const nombradoExacto = nombres.find(
    (n) =>
      menciona(norm, n) &&
      (!AMBIGUOS.has(n) || tieneContexto(n, CONTEXTO_LOTE)),
  );
  const nombradoAmbiguo =
    !nombradoExacto &&
    nombres.some((n) => AMBIGUOS.has(n) && menciona(norm, n));
  if (nombradoExacto) {
    // Palabra completa ("estela" no es "este", vale también para alias): 5 y decisiva.
    lotePts = 5;
    loteExacto = true;
  } else if (nombradoAmbiguo) {
    // Nombre ambiguo suelto, sin "lote" delante: mención débil, nunca decisiva.
    lotePts = 2;
  } else if (
    nombres.some(
      (n) =>
        sinEspacios(n).length >= 6 &&
        sinEspacios(norm).includes(sinEspacios(n)),
    )
  ) {
    // Substring sin espacios ("delia polaco" dictado junto o separado): 4.
    lotePts = 4;
    loteSubstring = true;
  } else if (
    // Substring con letras dobles colapsadas: cubre el token pegado al decir
    // "lote Accatoli" -> "lotteacatoli" (la doble c se pierde en la unión).
    nombres.some(
      (n) =>
        colapsar(sinEspacios(n)).length >= 6 &&
        colapsar(sinEspacios(norm)).includes(colapsar(sinEspacios(n))),
    )
  ) {
    lotePts = 4;
    loteSubstring = true;
  } else {
    const tokensLote = tokens.filter((t) => !STOP_LOTE.has(t));
    const s = Math.max(0, ...nombres.map((n) => mejorPalabra(n, tokensLote)));
    if (s >= 0.85) lotePts = 4;
    else if (s >= 0.7) lotePts = 2;
    if (lotePts === 0) {
      // Nº de lote ("lote 7", "lotte 7"): coincide número aislado.
      const nums = nombres.flatMap((n) => n.match(/\d+/g) ?? []);
      if (
        nums.some((num) => new RegExp(`\\blot+e+a?\\s*0*${num}\\b`).test(norm))
      )
        lotePts = 2;
    }
  }

  const campo = normalizar(lote.campo?.nombre ?? "");
  let campoPts = 0;
  if (
    menciona(norm, campo) &&
    (!AMBIGUOS.has(campo) || tieneContexto(campo, CONTEXTO_CAMPO))
  ) {
    campoPts = 2;
  } else {
    // Campo parcial: una palabra del campo mencionada (exacta o fuzzy ≥0.8,
    // ej. "hermelinda"≈"ermelinda perlo", "veloto"≈"bellotto") suma 1.
    // La comparación fuzzy usa equivalencias fonéticas del español
    // (b=v, ll→l, tt→t, h muda, letras dobles) porque es lo que el
    // transcripto suele deformar en nombres de campo.
    const fonetica = (s: string): string =>
      s
        .replace(/b/g, "v")
        .replace(/h/g, "")
        .replace(/ll/g, "l")
        .replace(/rr/g, "r")
        .replace(/(.)\1+/g, "$1");
    const tokensNorm = palabras(norm);
    const parcial = palabras(campo)
      .filter((w) => w.length >= 4)
      .some((w) => {
        if (menciona(norm, w)) return true;
        // Palabras largas de campo admiten más deformación de transcripción
        // ("ermelinda" escuchado "melinda" da 0,78 y debe contar).
        const umbral = w.length >= 7 ? 0.75 : 0.8;
        const umbralFon = w.length >= 7 ? 0.8 : 0.85;
        return tokensNorm.some(
          (t) =>
            similitud(w, t) >= umbral ||
            similitud(fonetica(w), fonetica(t)) >= umbralFon,
        );
      });
    campoPts = parcial ? 1 : 0;
  }
  // Bonus combinado: campo mencionado (total o parcial) + lote bien identificado.
  const combinadoPts = campoPts >= 1 && lotePts >= 4 ? 1 : 0;

  return {
    puntaje: empresaPts + lotePts + campoPts + combinadoPts,
    empresaPts,
    loteExacto,
    loteSubstring,
  };
}

/**
 * Recorta el encabezado "Productor X, Lote Y" del diagnóstico cuando el lote
 * fue auto-resuelto: el usuario dice esos datos al principio por convención y
 * no aportan a la observación. Solo recorta si las menciones aparecen al
 * inicio (primeros 160 caracteres, primera en los primeros 30) y si queda
 * texto útil (≥15 caracteres); si no, devuelve el texto intacto.
 * Cuando NO se resolvió no se recorta: el texto completo es la evidencia
 * para resolver manualmente.
 */
export function extraerObservacion(
  texto: string,
  lote: {
    descripcion?: string | null;
    empresa?: { nombre?: string | null } | null;
    campo?: { nombre?: string | null } | null;
  },
): string {
  const lower = texto.toLowerCase();
  const tokens: { word: string; end: number }[] = [];
  const re = /[^\s]+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(lower)) !== null) {
    tokens.push({ word: m[0], end: m.index + m[0].length });
  }
  if (tokens.length === 0) return texto;

  const objetivos = [
    ...palabras(normalizar(lote.empresa?.nombre ?? "")),
    ...palabras(normalizar(lote.descripcion ?? "")),
    ...palabras(normalizar(lote.campo?.nombre ?? "")),
  ];
  if (objetivos.length === 0) return texto;

  let inicio = Infinity;
  let fin = -1;
  let hallados = 0;
  const inicioTexto = lower.search(/[^\s]/);
  for (const obj of objetivos) {
    let mejor = 0;
    let mejorFin = -1;
    let mejorInicio = Infinity;
    for (const t of tokens) {
      const s = similitud(normalizar(t.word), obj);
      if (s > mejor) {
        mejor = s;
        mejorFin = t.end;
        mejorInicio = t.end - t.word.length;
      }
    }
    if (mejor >= 0.7) {
      hallados++;
      fin = Math.max(fin, mejorFin);
      inicio = Math.min(inicio, mejorInicio);
    }
  }
  if (hallados === 0 || inicio - inicioTexto > 30 || fin > 160) return texto;

  const resto = texto
    .slice(fin)
    .replace(/^[\s,.:;\-–—]+/, "")
    .trim();
  if (resto.length < 15) return texto;
  return resto.charAt(0).toUpperCase() + resto.slice(1);
}

/** Métricas de identificación de un texto, para comparar motores ASR. */
export interface EvaluacionVoz {
  unico: boolean;
  puntajeTop: number;
  margen: number;
  exactoId: boolean;
  loteExacto: boolean;
  loteSubstring: boolean;
  empresaPts: number;
  contenidoExacto: number;
}

/**
 * Compara dos evaluaciones de texto: positivo si `a` es mejor, negativo si
 * lo es `b`, 0 si empatan. Orden lexicográfico, de lo más decisivo a lo
 * accesorio:
 *  1. resolución única (el lote quedó identificado sin ambigüedad);
 *  2. puntaje del mejor candidato (productor + lote + campo);
 *  3. margen sobre el segundo candidato;
 *  4. nombre exacto de identificación en el texto ("Hermelinda" tal cual,
 *     no "Melinda");
 *  5. términos de contenido del catálogo reconocidos (malezas/insumos);
 *  6. flags del lote elegido (exacto, substring) y señal de empresa.
 * Sin verdad de terreno solo se puede comparar identificación sugerida:
 * un empate total lo resuelve el llamador (en producción, Whisper).
 */
export function compararEvaluacionesVoz(
  a: EvaluacionVoz,
  b: EvaluacionVoz,
): number {
  const claves: (keyof EvaluacionVoz)[] = [
    "unico",
    "puntajeTop",
    "margen",
    "exactoId",
    "contenidoExacto",
    "loteExacto",
    "loteSubstring",
    "empresaPts",
  ];
  for (const clave of claves) {
    const va = typeof a[clave] === "boolean" ? (a[clave] ? 1 : 0) : a[clave];
    const vb = typeof b[clave] === "boolean" ? (b[clave] ? 1 : 0) : b[clave];
    if (va !== vb) return (va as number) - (vb as number);
  }
  return 0;
}

/**
 * ¿La sugerencia de Parakeet alcanza para no llamar a Whisper? Único, o
 * líder fuerte (puntaje ≥5 con margen ≥3) con nombre de identificación
 * exacto/fonético en el texto. Es un umbral conservador, para validar
 * contra las mediciones del laboratorio: casos como #77 (puntaje 1, sin
 * margen) siguen comparando contra Whisper porque ahí el fallback puede
 * cambiar el ganador.
 */
export function parakeetSuficiente(ev: EvaluacionVoz): boolean {
  return ev.unico || (ev.exactoId && ev.puntajeTop >= 5 && ev.margen >= 3);
}

/** Motor ganador entre Parakeet y Whisper; en empate, Whisper. */
export function elegirMotorVoz(
  parakeet: EvaluacionVoz,
  whisper: EvaluacionVoz,
): "parakeet" | "whisper" {
  return compararEvaluacionesVoz(parakeet, whisper) > 0
    ? "parakeet"
    : "whisper";
}

/**
 * ¿Algún token del texto es fonéticamente igual a alguna palabra del
 * nombre? Equivalencias del español al transcribir: h muda, b=v, ll→l,
 * rr→r y letras dobles colapsadas. Exige igualdad de token completo:
 * "hermelinda"≈"ermelinda" y "veloto"≈"bellotto", pero "melinda"≠"ermelinda".
 */
export function tieneMencionFonetica(texto: string, nombres: string[]): boolean {
  const fonetica = (s: string): string =>
    s
      .replace(/b/g, "v")
      .replace(/h/g, "")
      .replace(/ll/g, "l")
      .replace(/rr/g, "r")
      .replace(/(.)\1+/g, "$1");
  const tokens = new Set(palabras(normalizar(texto)).map(fonetica));
  if (tokens.size === 0) return false;
  return nombres.some((n) =>
    palabras(normalizar(n)).some((w) => w.length >= 4 && tokens.has(fonetica(w))),
  );
}

/**
 * Hotwords con unigramas: cada nombre completo más cada palabra que lo
 * compone (≥3 caracteres). Sin los unigramas, "Ermelinda Perlo" como frase
 * no ayuda cuando el dictado dice solo "Hermelinda"/"Ermelinda".
 */
export function expandirHotwords(nombres: string[]): string[] {
  const out = new Set<string>();
  for (const nombre of nombres) {
    const limpio = nombre.trim();
    if (!limpio) continue;
    out.add(limpio);
    for (const w of limpio.split(/\s+/)) {
      if (w.length >= 3) out.add(w);
    }
  }
  return Array.from(out);
}

/** Cantidad de términos del catálogo de contenido mencionados tal cual. */
export function contarContenidoExacto(texto: string, terminos: string[]): number {
  const norm = normalizar(texto);
  if (!norm) return 0;
  const unicos = Array.from(
    new Set(terminos.map((t) => normalizar(t)).filter((t) => t.length >= 3)),
  );
  return unicos.filter((t) => menciona(norm, t)).length;
}
