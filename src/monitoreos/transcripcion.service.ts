import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

/**
 * Transcripción de audios de monitoreo (spike de voz).
 *
 * Proveedor configurable vía `TRANSCRIPTION_PROVIDER`:
 *  - `stub` (default): no llama a nadie, devuelve un texto fijo. Sirve para
 *    probar el flujo punta a punta sin keys ni costo.
 *  - `groq`: Whisper `whisper-large-v3` vía endpoint compatible OpenAI
 *    (modelo configurable con `GROQ_WHISPER_MODEL`). El modelo completo
 *    transcribe mejor los nombres propios que el turbo destilado.
 *    Requiere `GROQ_API_KEY` (cuenta gratuita).
 *  - `openai`: `whisper-1` (u$s 0,006/min; deprecado 26-feb-2027, migrar luego
 *    a `gpt-transcribe`). Requiere `OPENAI_API_KEY` + billing habilitado.
 *
 * Ambos proveedores reales comparten el formato de la Audio API de OpenAI
 * (multipart `file` + `model`), así que el cambio es solo de URL/modelo/key.
 */
export type TranscriptionProvider = "stub" | "groq" | "openai";

export interface TranscripcionResultado {
  texto: string;
  /** Duración aproximada en segundos (si el proveedor la informa). */
  duracionSeg?: number;
}

const MAX_MB = 25;

@Injectable()
export class TranscripcionService {
  private readonly logger = new Logger(TranscripcionService.name);
  readonly provider: TranscriptionProvider;

  constructor(private readonly config: ConfigService) {
    const raw = (config.get<string>("TRANSCRIPTION_PROVIDER") ?? "stub")
      .trim()
      .toLowerCase();
    this.provider = raw === "groq" || raw === "openai" ? raw : "stub";
    if (raw && raw !== this.provider) {
      this.logger.warn(
        `TRANSCRIPTION_PROVIDER="${raw}" no reconocido, uso "stub".`,
      );
    }
  }

  async transcribir(
    buffer: Buffer,
    nombreArchivo = "audio.m4a",
    mimeType = "audio/m4a",
    proveedor?: TranscriptionProvider,
    prompt?: string,
  ): Promise<TranscripcionResultado> {
    if (buffer.length > MAX_MB * 1024 * 1024) {
      throw new Error(`El audio supera el máximo de ${MAX_MB} MB.`);
    }
    switch (proveedor ?? this.provider) {
      case "groq":
        return this.transcribirRemoto(
          "https://api.groq.com/openai/v1/audio/transcriptions",
          this.requerirKey("GROQ_API_KEY"),
          this.config.get<string>("GROQ_WHISPER_MODEL")?.trim() ||
            "whisper-large-v3",
          buffer,
          nombreArchivo,
          mimeType,
          prompt,
        );
      case "openai":
        return this.transcribirRemoto(
          "https://api.openai.com/v1/audio/transcriptions",
          this.requerirKey("OPENAI_API_KEY"),
          "whisper-1",
          buffer,
          nombreArchivo,
          mimeType,
          prompt,
        );
      default:
        return {
          texto:
            "[stub] Transcripción pendiente: productor ejemplo, lote ejemplo, " +
            "observación de prueba. Configure TRANSCRIPTION_PROVIDER=groq|openai " +
            "para transcripción real.",
        };
    }
  }

  private requerirKey(nombre: string): string {
    const key = this.config.get<string>(nombre);
    if (!key) {
      throw new Error(
        `Falta ${nombre} en el entorno para TRANSCRIPTION_PROVIDER=${this.provider}.`,
      );
    }
    return key;
  }

  private async transcribirRemoto(
    url: string,
    apiKey: string,
    model: string,
    buffer: Buffer,
    nombreArchivo: string,
    mimeType: string,
    prompt?: string,
  ): Promise<TranscripcionResultado> {
    // Contexto del ámbito (productores/campos/lotes/insumos): ayuda a
    // Whisper con nombres propios. El prompt de Whisper es una condición
    // débil (no una lista cerrada). Groq lo limita a 896: por encima
    // responde 400 y la nota no se puede crear. Se recorta por bytes
    // UTF-8 (el conteo más estricto posible) para no pasarse con tildes.
    const recortarBytes = (s: string, maxBytes: number): string => {
      if (Buffer.byteLength(s, "utf8") <= maxBytes) return s;
      let out = "";
      let bytes = 0;
      for (const ch of s) {
        const b = Buffer.byteLength(ch, "utf8");
        if (bytes + b > maxBytes) break;
        out += ch;
        bytes += b;
      }
      return out.trimEnd();
    };
    const promptLimpio = prompt
      ? recortarBytes(prompt.replace(/\s+/g, " ").trim(), 896) || undefined
      : undefined;

    const armarForm = (incluirPrompt: boolean): FormData => {
      const form = new FormData();
      form.append(
        "file",
        new Blob([buffer as unknown as ArrayBuffer], { type: mimeType }),
        nombreArchivo,
      );
      form.append("model", model);
      form.append("language", "es");
      form.append("response_format", "verbose_json");
      form.append("temperature", "0");
      if (incluirPrompt && promptLimpio) form.append("prompt", promptLimpio);
      return form;
    };

    const postTranscripcion = async (form: FormData): Promise<Response> => {
      try {
        return await fetch(url, {
          method: "POST",
          headers: { Authorization: `Bearer ${apiKey}` },
          body: form,
          signal: AbortSignal.timeout(120_000),
        });
      } catch (e) {
        throw new Error(
          `No se pudo contactar al servicio de transcripción: ${(e as Error).message}`,
        );
      }
    };

    let respuesta = await postTranscripcion(armarForm(true));
    if (!respuesta.ok && respuesta.status === 400 && promptLimpio) {
      // Red de seguridad: si el proveedor rechaza el prompt (largo/formato),
      // se reintenta sin contexto antes que perder la nota.
      this.logger.warn(
        "Groq rechazó el prompt contextual (400); reintento sin prompt.",
      );
      respuesta = await postTranscripcion(armarForm(false));
    }
    if (!respuesta.ok) {
      const cuerpo = await respuesta.text().catch(() => "");
      this.logger.error(
        `Transcripción falló (${respuesta.status}): ${cuerpo.slice(0, 300)}`,
      );
      throw new Error(
        `El servicio de transcripción devolvió ${respuesta.status}.`,
      );
    }
    const data = (await respuesta.json()) as {
      text?: string;
      duration?: number;
    };
    const texto = (data.text ?? "").trim();
    if (!texto) throw new Error("La transcripción volvió vacía.");
    return {
      texto: texto.slice(0, 5000),
      duracionSeg:
        typeof data.duration === "number" ? data.duration : undefined,
    };
  }
}
