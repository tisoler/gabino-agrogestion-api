import { Injectable, Logger } from "@nestjs/common";
import { execFile } from "child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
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
  // Una sola corrida a la vez: cada llamada carga el encoder (~650 MB) y
  // dos en paralelo pueden agotar la memoria del server chico (OOM).
  private cola: Promise<unknown> = Promise.resolve();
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
    const tarea = this.cola.then(() =>
      this.transcribirInterno(buffer, nombreOriginal, hotwords),
    );
    this.cola = tarea.then(
      () => undefined,
      () => undefined,
    );
    return tarea;
  }

  private async transcribirInterno(
    buffer: Buffer,
    nombreOriginal: string,
    hotwords: string[],
  ): Promise<{ texto: string }> {
    const dir = mkdtempSync(join(tmpdir(), "parakeet-"));
    try {
      const wavPath = join(dir, "audio.wav");
      await this.aWav(buffer, nombreOriginal, wavPath);

      const hotPath = join(dir, "hotwords.txt");
      // Limpiar caracteres que el BPE no codifica (paréntesis, %, dos
      // puntos): sherpa saltea el término que no encodea, y un nombre con
      // ":" además rompería el formato "término :score".
      const limpiar = (h: string): string =>
        h
          .replace(/[:\r\n]/g, " ")
          .replace(/[()[\]{}%+/]/g, " ")
          .replace(/\s+/g, " ")
          .trim();
      const lineas = Array.from(
        new Set(hotwords.map(limpiar).filter(Boolean)),
      ).map((h) => `${h} :2.0`);
      writeFileSync(hotPath, lineas.join("\n") + "\n");
      this.logger.log(`Parakeet: ${lineas.length} hotwords`);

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
          "--num-threads=1",
          `--hotwords-file=${hotPath}`,
          // Score CLI 5.0 (las líneas van con :2.0): con 2.0 y la lista
          // completa del alcance el sesgo no alcanzaba a rescatar nombres;
          // 5.0 rescató #76/#77 en laboratorio sin romper el resto.
          "--hotwords-score=5.0",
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
      const err = e as {
        stderr?: string;
        message?: string;
        signal?: string;
      };
      // El stderr de sherpa arranca con un volcado enorme de la config: el
      // motivo real está después de "Creating recognizer". Si el proceso
      // murió cargando el modelo (OOM), el stderr termina ahí y la señal
      // (SIGKILL) es la confirmación.
      const crudo = err.stderr ?? err.message ?? "error";
      const idx = crudo.lastIndexOf("Creating recognizer");
      const base = (idx >= 0 ? crudo.slice(idx) : crudo.trim().slice(-500))
        .trim()
        .slice(0, 1200);
      const detalle = err.signal ? `${base} [señal=${err.signal}]` : base;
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
      writeFileSync(destino, this.wavFmt16(buffer));
      return;
    }
    const ext = (nombreOriginal.split(".").pop() ?? "m4a").toLowerCase();
    const entrada = join(dirname(destino), `entrada.${ext}`);
    writeFileSync(entrada, buffer);
    try {
      await execFileAsync(
        "ffmpeg",
        [
          "-y",
          "-i",
          entrada,
          "-ar",
          "16000",
          "-ac",
          "1",
          "-f",
          "wav",
          "-c:a",
          "pcm_s16le",
          destino,
        ],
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
    // afconvert escribe fmt extensible (40 bytes) y el lector de sherpa
    // exige 16: normalizar siempre tras convertir.
    writeFileSync(destino, this.wavFmt16(readFileSync(destino)));
  }

  /**
   * Reescribe el WAV como PCM plano con chunk fmt de 16 bytes. El lector
   * de sherpa (`Expected subchunk1_size 16`) rechaza el WAVE_FORMAT_EXTENSIBLE
   * que emite afconvert (y algunos grabadores): alcanza con quedarse con
   * los primeros 16 bytes del fmt, fijar el tag en 1 (PCM) y ajustar el
   * tamaño del RIFF. Si el wav ya es fmt16, queda intacto.
   */
  private wavFmt16(buffer: Buffer): Buffer {
    if (
      buffer.length < 44 ||
      buffer.toString("ascii", 0, 4) !== "RIFF" ||
      buffer.toString("ascii", 8, 12) !== "WAVE"
    ) {
      return buffer;
    }
    let pos = 12;
    let fmtPos = -1;
    let fmtSize = 0;
    while (pos + 8 <= buffer.length) {
      const id = buffer.toString("ascii", pos, pos + 4);
      const size = buffer.readUInt32LE(pos + 4);
      if (id === "fmt ") {
        fmtPos = pos;
        fmtSize = size;
        break;
      }
      pos += 8 + size + (size % 2);
    }
    if (fmtPos < 0 || fmtSize <= 16) return buffer;
    const fmt16 = Buffer.from(buffer.subarray(fmtPos + 8, fmtPos + 8 + 16));
    fmt16.writeUInt16LE(1, 0);
    const resto = buffer.subarray(fmtPos + 8 + fmtSize + (fmtSize % 2));
    const tamFmt = Buffer.alloc(4);
    tamFmt.writeUInt32LE(16, 0);
    const out = Buffer.concat([
      buffer.subarray(0, fmtPos),
      Buffer.from("fmt ", "ascii"),
      tamFmt,
      fmt16,
      resto,
    ]);
    out.writeUInt32LE(out.length - 8, 4);
    return out;
  }
}
