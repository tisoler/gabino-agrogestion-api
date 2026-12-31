import { Column, Entity, PrimaryColumn, UpdateDateColumn } from "typeorm";

/**
 * Parámetros de facturación (clave → valor en texto).
 * `tarifa_base` (precio del primer segmento del plan, editable por
 * sys-admin) y `plan_segmentos` (JSON con los segmentos del plan mensual).
 */
@Entity("facturacion_config")
export class FacturacionConfig {
  @PrimaryColumn({ type: "varchar", length: 50 })
  clave: string;

  @Column({ type: "varchar", length: 2000 })
  valor: string;

  @UpdateDateColumn({ name: "updated_at" })
  updatedAt: Date;
}
