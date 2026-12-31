import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
  ManyToOne,
  JoinColumn,
} from "typeorm";
import { Empresa } from "./empresa.entity";

export type CategoriaMalezaPeste = "maleza" | "peste";

/**
 * Catálogo global de malezas y pestes (zona centro de Argentina al inicio).
 * Solo alcance global (uid NULL + empresa NULL): lo gestionan sys-admin y
 * asesor-admin (como Variedades); el resto sólo lee.
 * Categoría: 'maleza' | 'peste' (de arranque).
 */
@Entity("maleza_peste")
export class MalezaPeste {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ length: 200 })
  nombre: string;

  @Column({ type: "varchar", length: 20 })
  categoria: CategoriaMalezaPeste;

  @Column({ type: "text", nullable: true })
  descripcion: string | null;

  @Column({ name: "id_empresa", nullable: true })
  idEmpresa: number | null;

  @ManyToOne(() => Empresa, { nullable: true })
  @JoinColumn({ name: "id_empresa" })
  empresa: Empresa | null;

  /**
   * UID de Firebase del asesor dueño (alcance "todos sus productores").
   * NULL + id_empresa NULL = global; NULL + id_empresa = de esa empresa.
   */
  @Column({
    name: "uid_propietario",
    type: "varchar",
    length: 128,
    nullable: true,
  })
  uidPropietario: string | null;

  @Column({ default: true })
  activo: boolean;

  @CreateDateColumn({ name: "created_at" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at" })
  updatedAt: Date;
}
