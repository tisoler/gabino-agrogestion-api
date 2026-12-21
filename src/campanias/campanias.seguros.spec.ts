import {
  buildSegurosCsv,
  buildSegurosRows,
  decimalADms,
  fmtEs,
  fmtFechaCorta,
  nombreArchivoSeguros,
  SEGUROS_HEADER,
} from "./campanias.seguros";
import type { Campania } from "../entities/campania.entity";

function camp(overrides: Partial<Record<string, unknown>> = {}): Campania {
  const base = {
    id: 1,
    idLote: 5,
    supSembrada: "18.5",
    fechaSiembra: "2026-05-20",
    lote: {
      descripcion: "VUJOVICH",
      idEmpresa: 3,
      empresa: { nombre: "Prod A" },
      campo: { nombre: "Campo X" },
      centroide: { lat: -33.531568, lng: -60.953492 },
    },
    cultivo: { nombre: "CEBADA" },
    variedad: { nombre: "DORADA 232" },
  };
  return { ...base, ...overrides } as unknown as Campania;
}

describe("decimalADms", () => {
  it("convierte decimal negativo (S/O) al formato de la aseguradora", () => {
    expect(decimalADms(-33.531568)).toBe("33º 31' 53,64''");
    expect(decimalADms(-60.953492)).toBe("60º 57' 12,57''");
  });

  it("formatea con padding y coma decimal", () => {
    expect(decimalADms(0.5)).toBe("0º 30' 00,00''");
    expect(decimalADms(-0.0001)).toBe("0º 0' 00,36''".replace("0' ", "00' "));
  });
});

describe("fmtEs / fmtFechaCorta", () => {
  it("fmtEs recorta ceros y usa coma", () => {
    expect(fmtEs(18.5)).toBe("18,5");
    expect(fmtEs(30)).toBe("30");
    expect(fmtEs(null)).toBe("");
    expect(fmtEs(0)).toBe("0");
  });

  it("fmtFechaCorta pasa YYYY-MM-DD a DD/MM/YYYY", () => {
    expect(fmtFechaCorta("2026-05-20")).toBe("20/05/2026");
    expect(fmtFechaCorta(null)).toBe("");
    expect(fmtFechaCorta("2026-05-20T10:00:00")).toBe("20/05/2026");
    expect(fmtFechaCorta("rara")).toBe("rara");
  });
});

describe("buildSegurosRows", () => {
  it("arma header y fila en el orden Productor/Campo/Lote con DMS y fecha corta", () => {
    const rows = buildSegurosRows([{ campania: camp(), qq: 30 }]);
    expect(rows[0]).toEqual(SEGUROS_HEADER);
    expect(rows[0].slice(0, 3)).toEqual(["PRODUCTOR", "CAMPO", "LOTE"]);
    expect(rows[1]).toEqual([
      "Prod A",
      "Campo X",
      "VUJOVICH",
      "18,5",
      "CEBADA",
      "33º 31' 53,64''",
      "60º 57' 12,57''",
      "20/05/2026",
      "DORADA 232",
      "30",
    ]);
  });

  it("sin centroide deja lat/lng vacíos y sin qq deja la celda vacía", () => {
    const c = camp({
      lote: {
        descripcion: "L1",
        idEmpresa: 9,
        empresa: null,
        campo: null,
        centroide: null,
      },
      cultivo: null,
      variedad: null,
      fechaSiembra: null,
      supSembrada: null,
    });
    const rows = buildSegurosRows([{ campania: c, qq: null }]);
    expect(rows[1][0]).toBe("Productor #9");
    expect(rows[1][1]).toBe("");
    expect(rows[1][5]).toBe("");
    expect(rows[1][6]).toBe("");
    expect(rows[1][7]).toBe("");
    expect(rows[1][9]).toBe("");
  });
});

describe("buildSegurosCsv", () => {
  it("incluye BOM, separador ; y escapa comillas", () => {
    const buf = buildSegurosCsv([["A;B", 'dijo "hola"']]);
    const text = buf.toString("utf8");
    expect(text.charCodeAt(0)).toBe(0xfeff);
    expect(text).toContain('"A;B";"dijo ""hola"""');
  });
});

describe("nombreArchivoSeguros", () => {
  afterEach(() => jest.useRealTimers());

  it("arma el nombre con fecha y sanitiza el nombre de la aseguradora", () => {
    jest.useFakeTimers().setSystemTime(new Date("2026-12-21T12:00:00Z"));
    expect(nombreArchivoSeguros("La Dulce", "xls")).toBe(
      "seguros-La Dulce-20261221.xls",
    );
    expect(nombreArchivoSeguros("  A/B:C  ", "csv")).toContain("A B C");
    expect(nombreArchivoSeguros("", "csv")).toContain("seguros-planilla-");
  });
});
