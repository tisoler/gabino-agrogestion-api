import { normalizarAlias } from "./lotes.service";

describe("normalizarAlias (lotes)", () => {
  it("undefined = no tocar; null/vacío = limpiar", () => {
    expect(normalizarAlias(undefined)).toBeUndefined();
    expect(normalizarAlias(null)).toBeNull();
    expect(normalizarAlias([])).toBeNull();
  });

  it("recorta, quita vacíos y duplicados case-insensitive", () => {
    expect(
      normalizarAlias(["  El Bajo ", "el bajo", "", "  ", "Norte"]),
    ).toEqual(["El Bajo", "Norte"]);
  });

  it("limita a 10 alias y 100 caracteres cada uno", () => {
    const muchos = Array.from({ length: 15 }, (_, i) => `a${i}`);
    expect(normalizarAlias(muchos)).toHaveLength(10);
    expect(normalizarAlias(["x".repeat(150)])?.[0]).toHaveLength(100);
  });
});
