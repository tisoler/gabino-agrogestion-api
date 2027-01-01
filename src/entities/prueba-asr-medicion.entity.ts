import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
} from "typeorm";

/**
 * Medición del laboratorio ASR (POST /pruebas/transcribir*): una fila por
 * comparación Whisper vs TinyASR vs Parakeet. Sin audio (solo textos y métricas).
 * `origen` = 'toma' (grabación en la vista) | 'borrador' (audio de un
 * monitoreo en borrador, `idMonitoreo` cuando aplica).
 */
@Entity("prueba_asr_medicion")
export class PruebaAsrMedicion {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: "id_usuario", type: "varchar", length: 128, nullable: true })
  idUsuario: string | null;

  @Column({ type: "varchar", length: 20 })
  origen: string;

  @Column({ name: "id_monitoreo", type: "int", nullable: true })
  idMonitoreo: number | null;

  @Column({ name: "texto_esperado", type: "text", nullable: true })
  textoEsperado: string | null;

  @Column({ name: "whisper_texto", type: "text", nullable: true })
  whisperTexto: string | null;

  @Column({ name: "whisper_ms", type: "int", nullable: true })
  whisperMs: number | null;

  @Column({ name: "whisper_resuelto", type: "boolean", nullable: true })
  whisperResuelto: boolean | null;

  @Column({ name: "whisper_id_lote", type: "int", nullable: true })
  whisperIdLote: number | null;

  @Column({
    name: "whisper_puntaje",
    type: "decimal",
    precision: 5,
    scale: 2,
    nullable: true,
  })
  whisperPuntaje: number | null;

  @Column({
    name: "wer_whisper",
    type: "decimal",
    precision: 5,
    scale: 4,
    nullable: true,
  })
  werWhisper: number | null;

  @Column({ name: "tiny_texto", type: "text", nullable: true })
  tinyTexto: string | null;

  @Column({ name: "tiny_ms", type: "int", nullable: true })
  tinyMs: number | null;

  @Column({ name: "tiny_resuelto", type: "boolean", nullable: true })
  tinyResuelto: boolean | null;

  @Column({ name: "tiny_id_lote", type: "int", nullable: true })
  tinyIdLote: number | null;

  @Column({
    name: "tiny_puntaje",
    type: "decimal",
    precision: 5,
    scale: 2,
    nullable: true,
  })
  tinyPuntaje: number | null;

  @Column({
    name: "wer_tiny",
    type: "decimal",
    precision: 5,
    scale: 4,
    nullable: true,
  })
  werTiny: number | null;

  @Column({ name: "parakeet_texto", type: "text", nullable: true })
  parakeetTexto: string | null;

  @Column({ name: "parakeet_ms", type: "int", nullable: true })
  parakeetMs: number | null;

  @Column({ name: "parakeet_resuelto", type: "boolean", nullable: true })
  parakeetResuelto: boolean | null;

  @Column({ name: "parakeet_id_lote", type: "int", nullable: true })
  parakeetIdLote: number | null;

  @Column({
    name: "parakeet_puntaje",
    type: "decimal",
    precision: 5,
    scale: 2,
    nullable: true,
  })
  parakeetPuntaje: number | null;

  @Column({
    name: "wer_parakeet",
    type: "decimal",
    precision: 5,
    scale: 4,
    nullable: true,
  })
  werParakeet: number | null;

  @CreateDateColumn({ name: "created_at" })
  createdAt: Date;
}
