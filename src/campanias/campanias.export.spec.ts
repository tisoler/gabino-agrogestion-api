import * as XLSX from "xlsx";
import { buildCampaniaXls } from "./campanias.export";

function campaniaFixture() {
  return {
    id: 1,
    idLote: 5,
    lote: { descripcion: "LOTE A/B:C" },
    cultivo: { nombre: "Soja" },
    variedad: { nombre: "DM 4670" },
    supSembrada: 100,
    supCosechada: 80,
    prodNetaTotalQq: 4000,
    precioXQq: 300,
    alquilerQqHa: 10,
    alquilerPrecioXQq: null,
    comercializacionPct: 10,
    cosechaXHa: 100,
    labores: [
      {
        idLabor: 1,
        costoLaborHa: 200,
        superficieLaboreada: 50,
        fecha: "2026-05-01",
        labor: { nombre: "Siembra" },
      },
    ],
    insumos: [
      {
        idInsumo: 1,
        unidadesHa: 2,
        costoUnidad: 10,
        superficieAplicada: 50,
        insumo: { nombre: "Glifosato" },
      },
    ],
    costos: [
      {
        idCosto: 1,
        unidadesHa: 3,
        costoUnidad: 10,
        costo: { nombre: "Flete" },
      },
    ],
  };
}

describe("buildCampaniaXls", () => {
  it("genera un XLS legible con cabecera, costos y resultados (dólar aplicado a insumos)", () => {
    const buf = buildCampaniaXls(campaniaFixture(), 1000);
    // Magic BIFF8 (.xls)
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf[0]).toBe(0xd0);
    expect(buf[1]).toBe(0xcf);

    const wb = XLSX.read(buf, { type: "buffer" });
    // Nombre de hoja saneado (sin / o :)
    expect(wb.SheetNames[0]).not.toMatch(/[\\/:*?"<>|]/);
    const rows = XLSX.utils.sheet_to_json<unknown[]>(
      wb.Sheets[wb.SheetNames[0]],
      {
        header: 1,
      },
    ) as unknown[][];
    const flat = rows.flat().map(String);
    expect(flat).toContain("LOTE A/B:C");
    expect(flat).toContain("Siembra");
    expect(flat).toContain("Glifosato");
    // Costo total de insumos en pesos: (2*10*50)/100 * 1000 = 10000, en la fila de totales.
    const idxInsumos = flat.indexOf("Costo total de insumos");
    expect(idxInsumos).toBeGreaterThanOrEqual(0);
    const filaInsumos =
      rows.find((r) => r.includes("Costo total de insumos")) ?? [];
    expect(filaInsumos).toContain(10000);
    // Costo alquiler = 10 qq/ha * 300 (fallback venta) = 3000 en $/ha
    const filaAlq = rows.find((r) => r.includes("Costo de alquiler")) ?? [];
    expect(filaAlq).toContain(3000);
  });

  it("sin dólar (default 1) los insumos quedan en USD", () => {
    const buf = buildCampaniaXls(campaniaFixture());
    const wb = XLSX.read(buf, { type: "buffer" });
    const rows = XLSX.utils.sheet_to_json<unknown[]>(
      wb.Sheets[wb.SheetNames[0]],
      {
        header: 1,
      },
    ) as unknown[][];
    const filaInsumos =
      rows.find((r) => r.includes("Costo total de insumos")) ?? [];
    expect(filaInsumos).toContain(10);
  });
});
