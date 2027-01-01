import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Post,
  Request,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { execFile } from "child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { promisify } from "util";
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";
import { FileInterceptor } from "@nestjs/platform-express";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { memoryStorage } from "multer";
import { FirebaseGuard } from "../auth/guards/firebase.guard";
import { RolesGuard } from "../auth/guards/roles.guard";
import { Roles } from "../auth/decorators/roles.decorator";
import { Roles as RolesConst } from "../constantes";
import { PruebaAsrMedicion } from "../entities/prueba-asr-medicion.entity";
import { TranscripcionService } from "../monitoreos/transcripcion.service";
import { SherpaParakeetService } from "../monitoreos/sherpa-parakeet.service";
import { MonitoreosService } from "../monitoreos/monitoreos.service";
import { TinyAsrService } from "./tinyasr.service";

const execFileAsync = promisify(execFile);

interface ResultadoMotor {
  texto: string | null;
  ms: number | null;
  error: string | null;
  identificacion?: Awaited<
    ReturnType<MonitoreosService["identificarLote"]>
  > | null;
}

/**
 * Laboratorio ASR (solo prueba, solo sys-admin): transcribe el mismo audio
 * con Whisper (Groq, con el mismo prompt contextual de producción),
 * Parakeet local con hotwords del alcance y TinyASR local, y devuelve los
 * textos con sus tiempos e identificación sugerida. Persiste cada
 * comparación en `prueba_asr_medicion`.
 */
@ApiTags("pruebas")
@Controller("pruebas")
@UseGuards(FirebaseGuard, RolesGuard)
@ApiBearerAuth()
export class PruebasController {
  constructor(
    private readonly transcripcion: TranscripcionService,
    private readonly tinyAsr: TinyAsrService,
    private readonly parakeet: SherpaParakeetService,
    private readonly monitoreos: MonitoreosService,
    @InjectRepository(PruebaAsrMedicion)
    private readonly medicionRepo: Repository<PruebaAsrMedicion>,
  ) {}

  /** Corre un motor con timing y captura su error sin cortar al otro. */
  private async correr(
    fn: () => Promise<{ texto: string }>,
  ): Promise<ResultadoMotor> {
    const t0 = Date.now();
    try {
      const r = await fn();
      return { texto: r.texto, ms: Date.now() - t0, error: null };
    } catch (e) {
      return { texto: null, ms: Date.now() - t0, error: (e as Error).message };
    }
  }

  /** Prompt contextual de producción para Whisper (si falla, sin prompt). */
  private async promptPara(user: any): Promise<string | undefined> {
    return this.monitoreos
      .promptContextoParaUsuario(user)
      .catch(() => undefined);
  }

  /**
   * Parakeet local con las hotwords del alcance del usuario (igual que en
   * `crearDesdeAudio`). Sin binario/modelo en este server, el motor vuelve
   * con error explícito y los otros siguen.
   */
  private async correrParakeet(
    buffer: Buffer,
    nombreOriginal: string,
    user: any,
  ): Promise<ResultadoMotor> {
    return this.correr(async () => {
      if (!this.parakeet.disponible()) {
        throw new Error(
          "Parakeet no disponible en este server (binario/modelo no instalados)",
        );
      }
      const { hotwords } = await this.monitoreos.hotwordsParaUsuario(user);
      return this.parakeet.transcribir(buffer, nombreOriginal, hotwords);
    });
  }

  /** Convierte un audio (m4a de la nota) a WAV PCM16 mono 16 kHz con afconvert (macOS). */
  private async convertirAWav16(buffer: Buffer): Promise<Buffer> {
    const dir = mkdtempSync(join(tmpdir(), "lab-asr-"));
    const entrada = join(dir, "audio.m4a");
    const salida = join(dir, "audio.wav");
    try {
      writeFileSync(entrada, buffer);
      await execFileAsync("afconvert", [
        "-f",
        "WAVE",
        "-d",
        "LEI16@16000",
        "-c",
        "1",
        entrada,
        salida,
      ]);
      return readFileSync(salida);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  @Post("transcribir")
  @Roles(RolesConst.SYS_ADMIN)
  @UseInterceptors(
    FileInterceptor("audio", {
      storage: memoryStorage(),
      limits: { fileSize: 25 * 1024 * 1024 },
    }),
  )
  @ApiConsumes("multipart/form-data")
  @ApiOperation({
    summary:
      "Comparar Whisper (Groq) vs Parakeet local vs TinyASR local con el mismo audio (WAV 16 kHz)",
  })
  async transcribir(
    @UploadedFile() audio: Express.Multer.File,
    @Request() req: any,
    @Body("esperado") esperado?: string,
  ): Promise<{
    whisper: ResultadoMotor;
    tinyasr: ResultadoMotor;
    parakeet: ResultadoMotor;
  }> {
    if (!audio) {
      throw new BadRequestException(
        "Falta el archivo de audio (campo 'audio').",
      );
    }
    if (
      !/audio\/x-wav|audio\/wav|audio\/wave/i.test(audio.mimetype) &&
      !/\.wav$/i.test(audio.originalname)
    ) {
      throw new BadRequestException(
        "El laboratorio espera WAV (la vista ya lo convierte a WAV 16 kHz).",
      );
    }

    const prompt = await this.promptPara(req.user);
    const [whisper, tinyasr, parakeet] = await Promise.all([
      this.correr(() =>
        this.transcripcion.transcribir(
          audio.buffer,
          audio.originalname,
          audio.mimetype,
          "groq",
          prompt,
        ),
      ),
      this.correr(() => this.tinyAsr.transcribir(audio.buffer)),
      this.correrParakeet(audio.buffer, audio.originalname, req.user),
    ]);
    await this.enriquecerIdentificacion([whisper, tinyasr, parakeet], req.user);
    await this.guardarMedicion({
      user: req.user,
      origen: "toma",
      textoEsperado: esperado ?? null,
      whisper,
      tinyasr,
      parakeet,
    });
    return { whisper, tinyasr, parakeet };
  }

  private async enriquecerIdentificacion(
    resultados: ResultadoMotor[],
    user: any,
  ): Promise<void> {
    for (const r of resultados) {
      if (!r.texto) continue;
      r.identificacion = await this.monitoreos
        .identificarLote(r.texto, user)
        .catch(() => null);
    }
  }

  /** WER normalizado (tokens) del obtenido contra el esperado; null si no hay esperado. */
  private wer(
    esperado: string | null | undefined,
    obtenido: string | null,
  ): number | null {
    if (!esperado?.trim() || !obtenido) return null;
    const tokens = (s: string): string[] =>
      s
        .toLowerCase()
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, "")
        .replace(/[^a-z0-9ñ ]/g, " ")
        .split(/\s+/)
        .filter(Boolean);
    const a = tokens(esperado);
    const b = tokens(obtenido);
    if (a.length === 0) return null;
    const dp = Array.from({ length: a.length + 1 }, (_, i) => i);
    for (let j = 1; j <= b.length; j++) {
      let prev = dp[0];
      dp[0] = j;
      for (let i = 1; i <= a.length; i++) {
        const tmp = dp[i];
        dp[i] = Math.min(
          dp[i] + 1,
          dp[i - 1] + 1,
          prev + (a[i - 1] === b[j - 1] ? 0 : 1),
        );
        prev = tmp;
      }
    }
    return Math.round((dp[a.length] / a.length) * 10000) / 10000;
  }

  /** Persiste la comparación (best-effort: si falla, no rompe la respuesta). */
  private async guardarMedicion(datos: {
    user: any;
    origen: "toma" | "borrador";
    idMonitoreo?: number | null;
    textoEsperado?: string | null;
    whisper: ResultadoMotor;
    tinyasr: ResultadoMotor;
    parakeet: ResultadoMotor;
  }): Promise<void> {
    const esperado = datos.textoEsperado?.trim() ? datos.textoEsperado : null;
    const legado = {
      idUsuario:
        String(datos.user?.firebaseUid ?? datos.user?.id ?? "") || null,
      origen: datos.origen,
      idMonitoreo: datos.idMonitoreo ?? null,
      textoEsperado: esperado,
      whisperTexto: datos.whisper.texto,
      whisperMs: datos.whisper.ms,
      whisperResuelto: datos.whisper.identificacion?.resuelto ?? null,
      whisperIdLote: datos.whisper.identificacion?.idLote ?? null,
      whisperPuntaje: datos.whisper.identificacion?.puntaje ?? null,
      werWhisper: esperado ? this.wer(esperado, datos.whisper.texto) : null,
      tinyTexto: datos.tinyasr.texto,
      tinyMs: datos.tinyasr.ms,
      tinyResuelto: datos.tinyasr.identificacion?.resuelto ?? null,
      tinyIdLote: datos.tinyasr.identificacion?.idLote ?? null,
      tinyPuntaje: datos.tinyasr.identificacion?.puntaje ?? null,
      werTiny: esperado ? this.wer(esperado, datos.tinyasr.texto) : null,
    };
    const completa = {
      ...legado,
      parakeetTexto: datos.parakeet.texto,
      parakeetMs: datos.parakeet.ms,
      parakeetResuelto: datos.parakeet.identificacion?.resuelto ?? null,
      parakeetIdLote: datos.parakeet.identificacion?.idLote ?? null,
      parakeetPuntaje: datos.parakeet.identificacion?.puntaje ?? null,
      werParakeet: esperado ? this.wer(esperado, datos.parakeet.texto) : null,
    };
    try {
      await this.medicionRepo.save(this.medicionRepo.create(completa));
      return;
    } catch {
      // Sin migración 055 (columnas parakeet_*): guardar al menos lo legacy
      // (Whisper/Tiny) en vez de perder la medición entera.
    }
    try {
      await this.medicionRepo.save(this.medicionRepo.create(legado));
    } catch {
      // La tabla puede no existir aún (migración 054 sin aplicar): el
      // laboratorio sigue funcionando sin persistir.
    }
  }

  @Get("mediciones")
  @Roles(RolesConst.SYS_ADMIN)
  @ApiOperation({ summary: "Laboratorio: historial de mediciones ASR" })
  async mediciones() {
    try {
      return await this.medicionRepo.find({
        order: { createdAt: "DESC" },
        take: 100,
      });
    } catch {
      // Sin migración 055 las columnas parakeet_* no existen y el find por
      // entidad falla: servir las filas tal cual están en la tabla.
      try {
        return await this.medicionRepo.query(
          'SELECT * FROM "prueba_asr_medicion" ORDER BY "created_at" DESC LIMIT 100',
        );
      } catch {
        return [];
      }
    }
  }

  @Get("borradores")
  @Roles(RolesConst.SYS_ADMIN)
  @ApiOperation({ summary: "Laboratorio: borradores con audio en Spaces" })
  async borradores(@Request() req: any) {
    return this.borradoresConAudio(req.user);
  }

  private async borradoresConAudio(user: any) {
    const todos = await this.monitoreos.findAll(user, { estado: "borrador" });
    return todos
      .filter((m) => !!m.audioUrl)
      .map((m) => ({
        id: m.id,
        fecha: m.fecha,
        hora: m.hora,
        diagnostico: m.diagnostico,
        observaciones: m.observaciones,
        audioUrl: m.audioUrl,
        idEmpresa: m.campania?.lote?.idEmpresa ?? null,
        lote: m.campania?.lote?.descripcion ?? null,
        periodo: m.campania?.campania ?? null,
        cultivo: m.campania?.cultivo?.nombre ?? null,
      }));
  }

  @Post("transcribir-borrador")
  @Roles(RolesConst.SYS_ADMIN)
  @ApiOperation({
    summary:
      "Laboratorio: re-transcribe el audio de un borrador con Whisper, Parakeet y TinyASR y registra la medición",
  })
  async transcribirBorrador(
    @Body() body: { id?: number },
    @Request() req: any,
  ): Promise<{
    id: number;
    whisper: ResultadoMotor;
    tinyasr: ResultadoMotor;
    parakeet: ResultadoMotor;
  }> {
    const id = Number(body?.id);
    if (!Number.isFinite(id) || id <= 0) {
      throw new BadRequestException("Falta el id del monitoreo.");
    }
    const monitoreo = await this.monitoreos.findOne(id, req.user);
    if (!monitoreo.audioUrl) {
      throw new BadRequestException("El monitoreo no tiene audio guardado.");
    }

    const respuesta = await fetch(monitoreo.audioUrl);
    if (!respuesta.ok) {
      throw new BadRequestException(
        `No se pudo descargar el audio (${respuesta.status}).`,
      );
    }
    const bufferM4a = Buffer.from(await respuesta.arrayBuffer());
    const wav = await this.convertirAWav16(bufferM4a).catch(() => null);

    const prompt = await this.promptPara(req.user);
    const [whisper, tinyasr, parakeet] = await Promise.all([
      this.correr(() =>
        this.transcripcion.transcribir(
          bufferM4a,
          "audio.m4a",
          "audio/m4a",
          "groq",
          prompt,
        ),
      ),
      this.correr(async () => {
        if (!wav) throw new Error("No se pudo convertir el audio a WAV 16 kHz");
        return this.tinyAsr.transcribir(wav);
      }),
      // Parakeet convierte m4a solo (ffmpeg/afconvert según el server).
      this.correrParakeet(bufferM4a, "audio.m4a", req.user),
    ]);
    await this.enriquecerIdentificacion([whisper, tinyasr, parakeet], req.user);
    await this.guardarMedicion({
      user: req.user,
      origen: "borrador",
      idMonitoreo: id,
      textoEsperado: monitoreo.diagnostico,
      whisper,
      tinyasr,
      parakeet,
    });
    return { id, whisper, tinyasr, parakeet };
  }
}
