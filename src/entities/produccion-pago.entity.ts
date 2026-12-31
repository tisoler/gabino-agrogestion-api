import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";
import { Campania } from "./campania.entity";

export type EstadoProduccionPago = "pendiente" | "pagado";

/**
 * Estado de pago de una producción (campaña).
 * Al pasar a "pagado" (cosecha) se congela el acumulado de cuotas mensuales
 * hasta ese mes en `monto`, con la cantidad de meses devengados en `meses`
 * y la cuota del segmento vigente en `precioReferencia`. Al volver a
 * "pendiente" se limpian para que el monto vuelva a calcularse en vivo con
 * el plan vigente. (Histórico: antes el monto era 1 quintal de pizarra o la
 * tarifa base; esos snapshots se conservan tal cual.)
 */
@Entity("produccion_pago")
export class ProduccionPago {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: "id_campania", unique: true })
  idCampania: number;

  @ManyToOne(() => Campania, { onDelete: "CASCADE" })
  @JoinColumn({ name: "id_campania" })
  campania: Campania;

  @Column({ type: "varchar", length: 10, default: "pendiente" })
  estado: EstadoProduccionPago;

  /**
   * Cuota mensual del segmento vigente al momento del pago (plan mensual).
   * Histórico: precio de pizarra ($/Tn) en snapshots previos al plan.
   */
  @Column("decimal", {
    name: "precio_referencia",
    precision: 14,
    scale: 2,
    nullable: true,
  })
  precioReferencia: number | null;

  @Column({ name: "uso_tarifa_base", default: false })
  usoTarifaBase: boolean;

  /** Monto congelado al pasar a pagado. */
  @Column("decimal", { precision: 14, scale: 2, nullable: true })
  monto: number | null;

  @Column({ name: "fecha_pago", type: "timestamptz", nullable: true })
  fechaPago: Date | null;

  /** Meses devengados congelados al pagar (semestre de alta → cosecha/pago, inclusivo). */
  @Column({ type: "int", nullable: true })
  meses: number | null;

  @CreateDateColumn({ name: "created_at" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at" })
  updatedAt: Date;
}
