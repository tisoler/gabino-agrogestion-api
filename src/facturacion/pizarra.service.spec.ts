import {
  PizarraService,
  cerealDeCultivo,
  normalizarNombre,
} from "./pizarra.service";

const repoFake = {} as never;
const service = new PizarraService(repoFake);
const priv = service as unknown as {
  parseNumeroEs: (s: string) => number | null;
  parseHtml: (h: string) => {
    precios: {
      cultivo: string;
      precioArs: number | null;
      sinCotizacion: boolean;
    }[];
  };
};

describe("pizarra: normalización y matching de cereales", () => {
  it("normalizarNombre quita acentos y baja a minúsculas", () => {
    expect(normalizarNombre("  Maíz Tardío ")).toBe("maiz tardio");
    expect(normalizarNombre("SOJA 1º")).toBe("soja 1º");
  });

  it("cerealDeCultivo matchea por contenido", () => {
    expect(cerealDeCultivo("Soja 1º")).toBe("soja");
    expect(cerealDeCultivo("Maíz")).toBe("maiz");
    expect(cerealDeCultivo("trigo pan")).toBe("trigo");
    expect(cerealDeCultivo("GIRASOL")).toBe("girasol");
    expect(cerealDeCultivo("Sorgo granífero")).toBe("sorgo");
    expect(cerealDeCultivo("Arroz")).toBeNull();
    expect(cerealDeCultivo("")).toBeNull();
  });
});

describe("pizarra: parseo numérico es-AR", () => {
  it("parseNumeroEs convierte miles con punto y decimal con coma", () => {
    expect(priv.parseNumeroEs("350.000,00")).toBe(350000);
    expect(priv.parseNumeroEs("1.234")).toBe(1234);
    expect(priv.parseNumeroEs("abc")).toBeNull();
  });
});

describe("pizarra: getMapaPrecios", () => {
  it("indexa por cultivo usando getPizarra cacheado/fallback", async () => {
    const svc = new PizarraService(repoFake);
    (svc as unknown as { getPizarra: jest.Mock }).getPizarra = jest
      .fn()
      .mockResolvedValue({
        fechaPizarra: "01/01/2026",
        tcBna: null,
        precios: [
          {
            cultivo: "soja",
            precioArs: 350000,
            precioUsd: 300,
            estimado: false,
            sinCotizacion: false,
          },
          {
            cultivo: "trigo",
            precioArs: null,
            precioUsd: null,
            estimado: false,
            sinCotizacion: true,
          },
        ],
        fuente: "cache",
        actualizadoEn: "",
      });
    const mapa = await svc.getMapaPrecios();
    expect(mapa.get("soja")?.precioArs).toBe(350000);
    expect(mapa.get("trigo")?.precioArs).toBeNull();
  });
});
