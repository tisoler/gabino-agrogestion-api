import { Injectable, Logger } from "@nestjs/common";
import { execFile } from "child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

/**
 * Transcripción local con TinyASR (librería Rust upstream, Apache-2.0) vía
 * el wrapper `tools/tinyasr-cli`. Solo para el laboratorio de comparación
 * (`POST /pruebas/transcribir`); el flujo de monitoreo sigue con el
 * proveedor configurado en TranscripcionService.
 *
 * Configuración por entorno:
 *  - TINYASR_CLI_PATH: binario wrapper (default: <cwd>/tools/tinyasr-cli).
 *  - TINYASR_MODEL_PATH: pack .tzf (default: <cwd>/tinyasr-models/es/en-es-it-pt.tzf).
 *  - TINYASR_VAD_PATH: silero_vad.onnx (default: <cwd>/tinyasr-models/es/silero_vad.onnx).
 * El audio debe ser WAV PCM16 mono 16 kHz (la vista de prueba lo genera así).
 */
@Injectable()
export class TinyAsrService {
  private readonly logger = new Logger(TinyAsrService.name);
  private readonly cliPath: string;
  private readonly modelPath: string;
  private readonly vadPath: string;

  constructor() {
    const cwd = process.cwd();
    this.cliPath =
      process.env.TINYASR_CLI_PATH ?? join(cwd, "tools", "tinyasr-cli");
    this.modelPath =
      process.env.TINYASR_MODEL_PATH ??
      join(cwd, "tinyasr-models", "es", "en-es-it-pt.tzf");
    this.vadPath =
      process.env.TINYASR_VAD_PATH ??
      join(cwd, "tinyasr-models", "es", "silero_vad.onnx");
  }

  async transcribir(buffer: Buffer): Promise<{ texto: string }> {
    for (const [nombre, ruta] of [
      ["binario (compilar tools/tinyasr-cli.c)", this.cliPath],
      ["modelo .tzf", this.modelPath],
      ["VAD", this.vadPath],
    ] as const) {
      if (!existsSync(ruta)) {
        throw new Error(`TinyASR no disponible: falta ${nombre} en ${ruta}`);
      }
    }

    const dir = mkdtempSync(join(tmpdir(), "tinyasr-"));
    const wavPath = join(dir, "audio.wav");
    try {
      writeFileSync(wavPath, buffer);
      const { stdout } = await execFileAsync(
        this.cliPath,
        [this.modelPath, this.vadPath, "es", wavPath, "4"],
        { timeout: 120_000, maxBuffer: 1024 * 1024 },
      );
      const texto = String(stdout).trim();
      if (!texto) throw new Error("TinyASR devolvió texto vacío");
      return { texto: texto.slice(0, 5000) };
    } catch (e) {
      const err = e as { stderr?: string; message?: string };
      const detalle = (err.stderr ?? err.message ?? "error").slice(0, 300);
      this.logger.warn(`TinyASR falló: ${detalle}`);
      throw new Error(`TinyASR falló: ${detalle}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
