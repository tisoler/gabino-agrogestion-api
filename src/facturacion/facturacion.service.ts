import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, Repository } from "typeorm";
import { Campania } from "../entities/campania.entity";
import { FacturacionConfig } from "../entities/facturacion-config.entity";
import { ProduccionPago } from "../entities/produccion-pago.entity";
import type { PrecioCereal } from "./pizarra.service";

export const CLAVE_TARIFA_BASE = "tarifa_base";
export const CLAVE_PLAN_SEGMENTOS = "plan_segmentos";
export const TARIFA_BASE_DEFAULT = 30000;

/** Un segmento del plan mensual: precio de la cuota según activas del mes. */
export interface SegmentoPlan {
  /** Activas hasta las que aplica (inclusive). `null` = tramo abierto. */
  hasta: number | null;
  /** Cuota mensual en $. */
  precio: number;
}

export const SEGMENTOS_PLAN_DEFAULT: SegmentoPlan[] = [
  { hasta: 3, precio: 30000 },
  { hasta: 6, precio: 35000 },
  { hasta: 9, precio: 40000 },
  { hasta: 12, precio: 45000 },
  { hasta: null, precio: 50000 },
];

export interface ProduccionBalance {
  idCampania: number;
  periodo: string;
  lote: string;
  cultivo: string;
  creadoEn: Date;
  fechaSiembra: string | null;
  estado: "pendiente" | "pagado";
  /** Monto: pendientes = acumulado de cuotas en vivo; pagadas = snapshot. */
  monto: number;
  /** Cuota mensual del segmento vigente al cierre de la producción. */
  precioReferencia: number | null;
  /** @deprecated siempre false con el plan mensual (compatibilidad). */
  usoTarifaBase: boolean;
  /** Meses devengados dentro del semestre de alta (inicio del semestre → pago/fin). */
  meses: number;
  fechaPago: Date | null;
}

export interface DuenoBalance {
  idUsuario: string;
  nombre: string;
  email: string;
  aCobrar: number;
  cobrado: number;
  producciones: ProduccionBalance[];
}

export interface EmpresaBalance {
  idEmpresa: number;
  nombre: string;
  aCobrar: number;
  cobrado: number;
  duenos: DuenoBalance[];
}

export interface Balance {
  desde: string;
  hasta: string;
  /** Precio del primer segmento (espejo de tarifa_base, compatibilidad). */
  tarifaBase: number;
  plan: {
    precioReferencia: number;
    segmentos: SegmentoPlan[];
  };
  /** Periodos de campaña disponibles para el filtro (sin filtrar). */
  periodosDisponibles: string[];
  /** @deprecated la pizarra ya no interviene en el cálculo. */
  fechaPizarra: string | null;
  /** @deprecated la pizarra ya no interviene en el cálculo. */
  tcBna: number | null;
  /** @deprecated la pizarra ya no interviene en el cálculo. */
  precios: PrecioCereal[];
  /** @deprecated la pizarra ya no interviene en el cálculo. */
  fuentePrecios: string;
  resumen: {
    aCobrar: number;
    cobrado: number;
    total: number;
    pendientes: number;
    pagados: number;
  };
  empresas: EmpresaBalance[];
}

// ---------------------------------------------------------------------------
// Cálculo del plan mensual (puro, testeable sin BD)
// ---------------------------------------------------------------------------

export interface ProduccionPlanInput {
  idCampania: number;
  idEmpresa: number;
  creadoEn: Date;
  estado: "pendiente" | "pagado";
  fechaPago: Date | null;
  montoSnapshot?: number | null;
  mesesSnapshot?: number | null;
}

export interface MontoPlan {
  monto: number;
  meses: number;
  /** Cuota del segmento vigente en el último mes de la producción. */
  precioSegmento: number;
}

const idxMes = (d: Date): number => d.getFullYear() * 12 + d.getMonth();

/** Precio de la cuota mensual para una cantidad de activas (0 si no hay). */
export function precioSegunActivas(
  activas: number,
  segmentos: SegmentoPlan[],
): number {
  if (activas <= 0) return 0;
  for (const s of segmentos) {
    if (s.hasta == null || activas <= s.hasta) return s.precio;
  }
  return segmentos[segmentos.length - 1]?.precio ?? 0;
}

/**
 * Valida/normaliza segmentos. Estricto: arreglo 1..20, precios > 0, `hasta`
 * enteros crecientes y sólo el último abierto. Devuelve null si no sirve
 * (para el fallback de lectura); con `estricto` lanza BadRequest.
 */
export function validarSegmentos(
  crudos: unknown,
  estricto = false,
): SegmentoPlan[] | null {
  const falla = (msg: string): null => {
    if (estricto) throw new BadRequestException(msg);
    return null;
  };
  if (!Array.isArray(crudos) || crudos.length === 0 || crudos.length > 20) {
    return falla("segmentos inválidos: se espera entre 1 y 20 tramos");
  }
  const out: SegmentoPlan[] = [];
  let anterior = 0;
  for (let i = 0; i < crudos.length; i++) {
    const c = crudos[i] as { hasta?: unknown; precio?: unknown };
    const precio = Number(c?.precio);
    if (!Number.isFinite(precio) || precio <= 0) {
      return falla(
        `segmentos inválidos: precio no válido en el tramo ${i + 1}`,
      );
    }
    const esUltimo = i === crudos.length - 1;
    if (c?.hasta == null) {
      if (!esUltimo)
        return falla(
          "segmentos inválidos: sólo el último tramo puede ser abierto",
        );
      out.push({ hasta: null, precio: Math.round(precio * 100) / 100 });
    } else {
      const hasta = Number(c.hasta);
      if (!Number.isInteger(hasta) || hasta <= anterior) {
        return falla(
          "segmentos inválidos: los valores de 'hasta' deben ser enteros crecientes",
        );
      }
      anterior = hasta;
      out.push({ hasta, precio: Math.round(precio * 100) / 100 });
    }
  }
  if (out[out.length - 1].hasta != null) {
    return falla(
      "segmentos inválidos: el último tramo debe ser abierto (hasta null)",
    );
  }
  return out;
}

/** Índice de mes del primer mes del semestre (ene–jun o jul–dic) de `d`. */
const inicioSemestreIdx = (d: Date): number => {
  const idx = idxMes(d);
  const mes = d.getMonth(); // 0-11
  return idx - (mes >= 6 ? mes - 6 : mes);
};

/**
 * Montos devengados por producción bajo el plan mensual.
 *
 * Cada producción pertenece al semestre de su fecha de creación
 * (ene–jun o jul–dic) y devenga las cuotas de ese semestre: la cuota
 * mensual es el precio del segmento según la cantidad de producciones
 * de la empresa en ese semestre, prorrateada entre ellas. Cargar tarde
 * en el semestre no reduce lo devengado (los meses se cuentan desde el
 * inicio del semestre), y el devengado se corta al pagar (cosecha) o al
 * terminar el semestre, lo que ocurra primero. Si está pagada con
 * snapshot, manda el snapshot (congelado).
 */
export function calcularMontosPlan(
  producciones: ProduccionPlanInput[],
  segmentos: SegmentoPlan[],
  hoy: Date = new Date(),
): Map<number, MontoPlan> {
  const hoyIdx = idxMes(hoy);
  const porEmpresaSemestre = new Map<string, ProduccionPlanInput[]>();
  for (const p of producciones) {
    const clave = `${p.idEmpresa}:${inicioSemestreIdx(new Date(p.creadoEn))}`;
    const arr = porEmpresaSemestre.get(clave) ?? [];
    arr.push(p);
    porEmpresaSemestre.set(clave, arr);
  }

  const resultado = new Map<number, MontoPlan>();
  for (const grupo of porEmpresaSemestre.values()) {
    const inicioSem = inicioSemestreIdx(new Date(grupo[0].creadoEn));
    const finSem = inicioSem + 5;
    const cuota = precioSegunActivas(grupo.length, segmentos);
    const montoPorMes = grupo.length > 0 ? cuota / grupo.length : 0;

    for (const p of grupo) {
      const cierre =
        p.estado === "pagado" && p.fechaPago
          ? Math.min(idxMes(new Date(p.fechaPago)), finSem)
          : Math.min(hoyIdx, finSem);
      const fin = Math.max(cierre, inicioSem);
      const meses = fin - inicioSem + 1;
      resultado.set(p.idCampania, {
        monto:
          p.estado === "pagado" && p.montoSnapshot != null
            ? Number(p.montoSnapshot)
            : montoPorMes * meses,
        meses:
          p.estado === "pagado" && p.mesesSnapshot != null
            ? Number(p.mesesSnapshot)
            : meses,
        precioSegmento: cuota,
      });
    }
  }
  return resultado;
}

// ---------------------------------------------------------------------------
// Servicio
// ---------------------------------------------------------------------------

@Injectable()
export class FacturacionService {
  constructor(
    @InjectRepository(Campania) private campaniaRepo: Repository<Campania>,
    @InjectRepository(ProduccionPago)
    private pagoRepo: Repository<ProduccionPago>,
    @InjectRepository(FacturacionConfig)
    private configRepo: Repository<FacturacionConfig>,
  ) {}

  async getTarifaBase(): Promise<number> {
    const row = await this.configRepo.findOne({
      where: { clave: CLAVE_TARIFA_BASE },
    });
    const v = row != null ? Number(row.valor) : NaN;
    return Number.isFinite(v) && v > 0 ? v : TARIFA_BASE_DEFAULT;
  }

  /** Segmentos vigentes; ante config ausente/inválida, defaults con el precio de tarifa_base en el primer tramo. */
  async getPlanSegmentos(): Promise<SegmentoPlan[]> {
    const [row, tarifaBase] = await Promise.all([
      this.configRepo.findOne({ where: { clave: CLAVE_PLAN_SEGMENTOS } }),
      this.getTarifaBase(),
    ]);
    if (row?.valor) {
      try {
        const parsed = validarSegmentos(JSON.parse(String(row.valor)));
        if (parsed) return parsed;
      } catch {
        // JSON corrupto: cae a defaults abajo.
      }
    }
    return SEGMENTOS_PLAN_DEFAULT.map((s, i) =>
      i === 0 ? { ...s, precio: tarifaBase } : s,
    );
  }

  async setPlanSegmentos(
    segmentosRaw: unknown,
  ): Promise<{ segmentos: SegmentoPlan[] }> {
    const segmentos = validarSegmentos(segmentosRaw, true) as SegmentoPlan[];
    await this.configRepo.upsert(
      { clave: CLAVE_PLAN_SEGMENTOS, valor: JSON.stringify(segmentos) },
      ["clave"],
    );
    // Espejo: tarifa_base = precio del primer tramo (compatibilidad).
    await this.configRepo.upsert(
      { clave: CLAVE_TARIFA_BASE, valor: String(segmentos[0].precio) },
      ["clave"],
    );
    return { segmentos };
  }

  async setTarifaBase(valor: number): Promise<{ tarifaBase: number }> {
    if (!Number.isFinite(valor) || valor <= 0) {
      throw new BadRequestException("La tarifa base debe ser mayor a 0");
    }
    const segmentos = await this.getPlanSegmentos();
    segmentos[0] = { ...segmentos[0], precio: valor };
    await this.setPlanSegmentos(segmentos);
    return { tarifaBase: valor };
  }

  /**
   * Balance de producciones agrupado por empresa → dueño.
   * Filtra por `campania.created_at` y, opcionalmente, por periodo de
   * campaña. Sin fechas = sin filtro de fechas (todo el histórico).
   */
  async getBalance(
    desde?: string,
    hasta?: string,
    campania?: string,
  ): Promise<Balance> {
    const { desdeDate, hastaDate } = this.resolverRango(desde, hasta);
    const segmentos = await this.getPlanSegmentos();
    const periodo = campania?.trim() ? campania.trim() : null;

    const qb = this.campaniaRepo
      .createQueryBuilder("c")
      .leftJoinAndSelect("c.lote", "lote")
      .leftJoinAndSelect("lote.empresa", "empresa")
      .leftJoinAndSelect("c.cultivo", "cultivo")
      .where("c.activo = true")
      .andWhere("c.created_at >= :desde", { desde: desdeDate })
      .andWhere("c.created_at <= :hasta", { hasta: hastaDate })
      .orderBy("empresa.nombre", "ASC")
      .addOrderBy("lote.nombre_usuario", "ASC")
      .addOrderBy("c.created_at", "DESC");
    if (periodo) qb.andWhere("c.campania = :periodo", { periodo });
    const filas = await qb.getMany();

    const pagosRaw: {
      id_campania: number;
      estado: string;
      monto: string | null;
      meses: number | null;
      fecha_pago: Date | null;
    }[] = await this.campaniaRepo.query(
      `SELECT p.id_campania, p.estado, p.monto, p.meses, p.fecha_pago
       FROM produccion_pago p
       INNER JOIN campania c ON c.id = p.id_campania
       WHERE c.activo = true AND c.created_at >= $1 AND c.created_at <= $2
       AND ($3::text IS NULL OR c.campania = $3)`,
      [desdeDate, hastaDate, periodo],
    );
    const pagos = new Map(pagosRaw.map((p) => [Number(p.id_campania), p]));

    const periodosRaw: { campania: string }[] = await this.campaniaRepo.query(
      `SELECT DISTINCT campania FROM campania WHERE activo = true ORDER BY campania DESC`,
    );
    const periodosDisponibles = periodosRaw
      .map((r) => r.campania)
      .filter((c) => typeof c === "string" && c.trim() !== "");

    const inputs: ProduccionPlanInput[] = filas.map((c) => {
      const pago = pagos.get(c.id);
      return {
        idCampania: c.id,
        idEmpresa: c.lote?.idEmpresa ?? 0,
        creadoEn: c.createdAt,
        estado: pago?.estado === "pagado" ? "pagado" : "pendiente",
        fechaPago: pago?.fecha_pago ?? null,
        montoSnapshot: pago?.monto != null ? Number(pago.monto) : null,
        mesesSnapshot: pago?.meses != null ? Number(pago.meses) : null,
      };
    });
    const montos = calcularMontosPlan(inputs, segmentos, new Date());

    const empresas = new Map<number, EmpresaBalance>();
    let pendientes = 0;
    let pagados = 0;

    for (const c of filas) {
      const pago = pagos.get(c.id);
      const estado = pago?.estado === "pagado" ? "pagado" : "pendiente";
      const calc = montos.get(c.id) ?? {
        monto: 0,
        meses: 0,
        precioSegmento: 0,
      };
      const monto = Math.round(calc.monto * 100) / 100;

      const idEmpresa = c.lote?.idEmpresa ?? 0;
      let empresa = empresas.get(idEmpresa);
      if (!empresa) {
        empresa = {
          idEmpresa,
          nombre: c.lote?.empresa?.nombre ?? `Empresa #${idEmpresa}`,
          aCobrar: 0,
          cobrado: 0,
          duenos: [],
        };
        empresas.set(idEmpresa, empresa);
      }
      const uid = c.lote?.idUsuario ?? "sin-dueno";
      let dueno = empresa.duenos.find((d) => d.idUsuario === uid);
      if (!dueno) {
        dueno = {
          idUsuario: uid,
          nombre: c.lote?.nombreUsuario?.trim() || c.lote?.emailUsuario || uid,
          email: c.lote?.emailUsuario ?? "",
          aCobrar: 0,
          cobrado: 0,
          producciones: [],
        };
        empresa.duenos.push(dueno);
      }
      const prod: ProduccionBalance = {
        idCampania: c.id,
        periodo: c.campania,
        lote: c.lote?.descripcion?.trim() || `Lote #${c.idLote}`,
        cultivo: c.cultivo?.nombre ?? `#${c.idCultivo}`,
        creadoEn: c.createdAt,
        fechaSiembra: c.fechaSiembra ?? null,
        estado,
        monto,
        precioReferencia: calc.precioSegmento,
        usoTarifaBase: false,
        meses: calc.meses,
        fechaPago: pago?.fecha_pago ?? null,
      };
      dueno.producciones.push(prod);
      if (estado === "pagado") {
        dueno.cobrado += prod.monto;
        empresa.cobrado += prod.monto;
        pagados += 1;
      } else {
        dueno.aCobrar += prod.monto;
        empresa.aCobrar += prod.monto;
        pendientes += 1;
      }
    }

    const redondear = (n: number) => Math.round(n * 100) / 100;
    for (const e of empresas.values()) {
      e.aCobrar = redondear(e.aCobrar);
      e.cobrado = redondear(e.cobrado);
      for (const d of e.duenos) {
        d.aCobrar = redondear(d.aCobrar);
        d.cobrado = redondear(d.cobrado);
        // Periodo desc → siembra desc (nulls last) → creación desc.
        d.producciones.sort((a, b) => {
          const porPeriodo = b.periodo.localeCompare(a.periodo);
          if (porPeriodo !== 0) return porPeriodo;
          if (a.fechaSiembra !== b.fechaSiembra) {
            if (a.fechaSiembra == null) return 1;
            if (b.fechaSiembra == null) return -1;
            return b.fechaSiembra.localeCompare(a.fechaSiembra);
          }
          const porCreada =
            new Date(b.creadoEn).getTime() - new Date(a.creadoEn).getTime();
          return porCreada !== 0 ? porCreada : b.idCampania - a.idCampania;
        });
      }
    }

    // Resumen derivado de los totales por empresa (fuente única de verdad).
    const aCobrar = [...empresas.values()].reduce(
      (acc, e) => acc + e.aCobrar,
      0,
    );
    const cobrado = [...empresas.values()].reduce(
      (acc, e) => acc + e.cobrado,
      0,
    );

    return {
      desde: desdeDate.toISOString().slice(0, 10),
      hasta: hastaDate.toISOString().slice(0, 10),
      tarifaBase: segmentos[0].precio,
      plan: {
        precioReferencia: segmentos[0].precio,
        segmentos,
      },
      periodosDisponibles,
      fechaPizarra: null,
      tcBna: null,
      precios: [],
      fuentePrecios: "db",
      resumen: {
        aCobrar: redondear(aCobrar),
        cobrado: redondear(cobrado),
        total: redondear(aCobrar + cobrado),
        pendientes,
        pagados,
      },
      empresas: [...empresas.values()],
    };
  }

  /**
   * Cambia el estado de pago de una producción. Al pasar a "pagado" congela
   * el acumulado de cuotas mensuales hasta el mes en curso (cosecha), con
   * su cantidad de meses y la cuota del segmento vigente; al volver a
   * "pendiente" los limpia para recalcular en vivo con el plan vigente.
   */
  async setEstadoPago(idCampania: number, estado: "pendiente" | "pagado") {
    const campania = await this.campaniaRepo.findOne({
      where: { id: idCampania },
      relations: { lote: true },
    });
    if (!campania) throw new NotFoundException("Producción no encontrada");

    let pago = await this.pagoRepo.findOne({ where: { idCampania } });
    if (!pago) {
      pago = this.pagoRepo.create({ idCampania, estado: "pendiente" });
    }
    if (estado === "pagado") {
      const ahora = new Date();
      const idEmpresa = campania.lote?.idEmpresa ?? 0;
      const hermanas = await this.campaniaRepo.find({
        where: { activo: true, lote: { idEmpresa } },
        relations: { lote: true },
        order: { createdAt: "ASC" },
      });
      const pagosHermanas = await this.pagoRepo.find({
        where: { idCampania: In(hermanas.map((c) => c.id)) },
      });
      const pagoPorId = new Map(pagosHermanas.map((p) => [p.idCampania, p]));
      const inputs: ProduccionPlanInput[] = hermanas.map((c) => {
        if (c.id === idCampania) {
          return {
            idCampania: c.id,
            idEmpresa,
            creadoEn: c.createdAt,
            estado: "pagado" as const,
            fechaPago: ahora,
            montoSnapshot: null,
            mesesSnapshot: null,
          };
        }
        const pg = pagoPorId.get(c.id);
        return {
          idCampania: c.id,
          idEmpresa,
          creadoEn: c.createdAt,
          estado:
            pg?.estado === "pagado"
              ? ("pagado" as const)
              : ("pendiente" as const),
          fechaPago: pg?.fechaPago ?? null,
          montoSnapshot: pg?.monto != null ? Number(pg.monto) : null,
          mesesSnapshot: pg?.meses != null ? Number(pg.meses) : null,
        };
      });
      const segmentos = await this.getPlanSegmentos();
      const calc = calcularMontosPlan(inputs, segmentos, ahora).get(idCampania);
      pago.estado = "pagado";
      pago.precioReferencia = calc?.precioSegmento ?? segmentos[0].precio;
      pago.usoTarifaBase = false;
      pago.monto = Math.round((calc?.monto ?? 0) * 100) / 100;
      pago.meses = calc?.meses ?? null;
      pago.fechaPago = ahora;
    } else {
      pago.estado = "pendiente";
      pago.precioReferencia = null;
      pago.usoTarifaBase = false;
      pago.monto = null;
      pago.meses = null;
      pago.fechaPago = null;
    }
    const saved = await this.pagoRepo.save(pago);
    return {
      idCampania,
      estado: saved.estado,
      monto: saved.monto != null ? Number(saved.monto) : null,
      precioReferencia:
        saved.precioReferencia != null ? Number(saved.precioReferencia) : null,
      usoTarifaBase: saved.usoTarifaBase,
      meses: saved.meses != null ? Number(saved.meses) : null,
      fechaPago: saved.fechaPago,
    };
  }

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  private resolverRango(
    desde?: string,
    hasta?: string,
  ): {
    desdeDate: Date;
    hastaDate: Date;
  } {
    const desdeDate = desde
      ? new Date(`${desde}T00:00:00`)
      : new Date(1900, 0, 1);
    const hastaDate = hasta
      ? new Date(`${hasta}T23:59:59.999`)
      : new Date(9999, 11, 31, 23, 59, 59, 999);
    if (
      Number.isNaN(desdeDate.getTime()) ||
      Number.isNaN(hastaDate.getTime())
    ) {
      throw new BadRequestException("Rango de fechas inválido (YYYY-MM-DD)");
    }
    return { desdeDate, hastaDate };
  }
}
