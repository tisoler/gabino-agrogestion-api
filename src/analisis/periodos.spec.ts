import {
  normalizarCampania,
  normalizarPeriodo,
  parseMes,
  resolverVentana,
} from "./periodos";

describe("periodos (analisis)", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(2026, 10, 26, 12, 0, 0));
  });
  afterEach(() => jest.useRealTimers());

  it("normalizarPeriodo acepta los tres valores y rechaza otros", () => {
    expect(normalizarPeriodo("actual")).toBe("actual");
    expect(normalizarPeriodo("mes")).toBe("mes");
    expect(normalizarPeriodo("campania")).toBe("campania");
    expect(normalizarPeriodo()).toBe("actual");
    expect(() => normalizarPeriodo("semana")).toThrow(/periodo inválido/);
  });

  it("resolverVentana actual = últimos 7 días", () => {
    const v = resolverVentana("actual");
    expect(v.start.getDate()).toBe(20);
    expect(v.end.getDate()).toBe(26);
    expect(v.campania).toBeNull();
  });

  it("resolverVentana mes = mes calendario indicado y mesParaSerieAnual", () => {
    const v = resolverVentana("mes", "2026-02");
    expect(v.start.getFullYear()).toBe(2026);
    expect(v.start.getMonth()).toBe(1);
    expect(v.start.getDate()).toBe(1);
    // 2026 no es bisiesto: febrero termina el 28.
    expect(v.end.getDate()).toBe(28);
    expect(v.mesParaSerieAnual).toEqual({ anio: 2026, mes: 2 });
  });

  it("resolverVentana campania arranca el 1º de julio del año inicial", () => {
    const v = resolverVentana("campania", "25/26");
    expect(v.campania).toBe("25/26");
    expect(v.start.getFullYear()).toBe(2025);
    expect(v.start.getMonth()).toBe(6);
    expect(v.start.getDate()).toBe(1);
  });

  it("parseMes válido y fallback al mes actual ante inválido", () => {
    expect(parseMes("2026-03")).toEqual({ anio: 2026, mes: 3 });
    expect(parseMes("2026-13")).toEqual({ anio: 2026, mes: 11 });
    expect(parseMes()).toEqual({ anio: 2026, mes: 11 });
  });

  it("normalizarCampania valida el par consecutivo y si no usa la vigente jul-jul", () => {
    expect(normalizarCampania("25/26")).toBe("25/26");
    expect(normalizarCampania("25/27")).toBe("26/27");
    expect(normalizarCampania()).toBe("26/27");
  });
});
