import { Injectable, Logger } from "@nestjs/common";
import { execFile } from "child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

/**
 * Transcripción local con Parakeet-TDT (sherpa-onnx, binario nightly
 * precompilado) + hotwords con el vocabulario del alcance (productores,
 * campos, lotes, malezas/pestes, insumos, frecuentes). A diferencia del
 * `prompt` de Whisper (896 bytes, condición débil), los hotwords son
 * sesgo de decodificación real y sin límite de tamaño — es la "memoria
 * externa" del dominio, gratis por uso.
 *
 * Si el binario o el modelo no están instalados en el server,
 * `disponible()` devuelve false y el flujo cae a Whisper (Groq) solo.
 *
 * Instalación (Ubuntu, sin compilar):
 *  - Binario: tarball `sherpa-onnx-nightly-linux-x64-shared` de GitHub
 *    releases de k2-fsa/sherpa-onnx → `bin/sherpa-onnx-offline` + `lib/`.
 *  - Modelo: `csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8`
 *    (encoder/decoder/joiner int8 + tokens.txt + bpe.vocab, ~672 MB).
 *  - `ffmpeg` para convertir m4a/mp3 a WAV 16 kHz (en Mac se usa afconvert).
 *
 * Entorno:
 *  - SHERPA_BIN: ruta a `sherpa-onnx-offline`
 *    (default: <cwd>/tools/sherpa-onnx/bin/sherpa-onnx-offline).
 *  - SHERPA_MODEL_DIR: directorio del modelo
 *    (default: <cwd>/tools/parakeet).
 */
@Injectable()
export class SherpaParakeetService {
  private readonly logger = new Logger(SherpaParakeetService.name);
  private readonly cwd = process.cwd();
  readonly binPath =
    process.env.SHERPA_BIN ??
    join(this.cwd, "tools", "sherpa-onnx", "bin", "sherpa-onnx-offline");
  readonly modelDir =
    process.env.SHERPA_MODEL_DIR ?? join(this.cwd, "tools", "parakeet");

  private readonly archivos = [
    "encoder.int8.onnx",
    "decoder.int8.onnx",
    "joiner.int8.onnx",
    "tokens.txt",
    "bpe.vocab",
  ];

  /** ¿Están el binario y el modelo completos en este server? */
  disponible(): boolean {
    return (
      existsSync(this.binPath) &&
      this.archivos.every((f) => existsSync(join(this.modelDir, f)))
    );
  }

  async transcribir(
    buffer: Buffer,
    nombreOriginal: string,
    hotwords: string[],
  ): Promise<{ texto: string }> {
    const dir = mkdtempSync(join(tmpdir(), "parakeet-"));
    try {
      const wavPath = join(dir, "audio.wav");
      await this.aWav(buffer, nombreOriginal, wavPath);

      const hotPath = join(dir, "hotwords.txt");
      const lineas = Array.from(
        new Set(hotwords.map((h) => h.trim()).filter(Boolean)),
      ).map((h) => `${h} :2.0`);
      writeFileSync(hotPath, lineas.join("\n") + "\n");

      const libDir = join(dirname(this.binPath), "..", "lib");
      const env = {
        ...process.env,
        LD_LIBRARY_PATH: [libDir, process.env.LD_LIBRARY_PATH ?? ""]
          .filter(Boolean)
          .join(":"),
        DYLD_LIBRARY_PATH: [libDir, process.env.DYLD_LIBRARY_PATH ?? ""]
          .filter(Boolean)
          .join(":"),
      };
      const { stdout } = await execFileAsync(
        this.binPath,
        [
          `--tokens=${join(this.modelDir, "tokens.txt")}`,
          `--encoder=${join(this.modelDir, "encoder.int8.onnx")}`,
          `--decoder=${join(this.modelDir, "decoder.int8.onnx")}`,
          `--joiner=${join(this.modelDir, "joiner.int8.onnx")}`,
          "--decoding-method=modified_beam_search",
          "--max-active-paths=4",
          `--hotwords-file=${hotPath}`,
          "--hotwords-score=2.0",
          "--modeling-unit=bpe",
          `--bpe-vocab=${join(this.modelDir, "bpe.vocab")}`,
          wavPath,
        ],
        { timeout: 120_000, maxBuffer: 1024 * 1024, env },
      );
      const m = String(stdout).match(/"text"\s*:\s*"((?:\\.|[^"\\])*)"/);
      if (!m) throw new Error("Parakeet no devolvió texto");
      const texto = (JSON.parse(`"${m[1]}"`) as string).trim();
      if (!texto) throw new Error("Parakeet devolvió texto vacío");
      return { texto: texto.slice(0, 5000) };
    } catch (e) {
      const err = e as { stderr?: string; message?: string };
      const detalle = (err.stderr ?? err.message ?? "error").slice(0, 300);
      this.logger.warn(`Parakeet falló: ${detalle}`);
      throw new Error(`Parakeet falló: ${detalle}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  /** Deja el audio como WAV PCM16 mono 16 kHz en `destino`. */
  private async aWav(
    buffer: Buffer,
    nombreOriginal: string,
    destino: string,
  ): Promise<void> {
    const esWav =
      buffer.length > 12 &&
      buffer.toString("ascii", 0, 4) === "RIFF" &&
      buffer.toString("ascii", 8, 12) === "WAVE";
    if (esWav) {
      writeFileSync(destino, buffer);
      return;
    }
    const ext = (nombreOriginal.split(".").pop() ?? "m4a").toLowerCase();
    const entrada = join(dirname(destino), `entrada.${ext}`);
    writeFileSync(entrada, buffer);
    try {
      await execFileAsync(
        "ffmpeg",
        ["-y", "-i", entrada, "-ar", "16000", "-ac", "1", "-f", "wav", destino],
        { timeout: 60_000 },
      );
    } catch (e) {
      const codigo = (e as NodeJS.ErrnoException).code;
      if (codigo !== "ENOENT") throw e;
      // Sin ffmpeg (Mac de desarrollo): afconvert como respaldo.
      await execFileAsync(
        "afconvert",
        ["-f", "WAVE", "-d", "LEI16@16000", entrada, destino],
        { timeout: 60_000 },
      );
    }
  }
}
