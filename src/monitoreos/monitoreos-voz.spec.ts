import {
  EvaluacionVoz,
  compararEvaluacionesVoz,
  contarContenidoExacto,
  elegirMotorVoz,
  expandirHotwords,
  parakeetSuficiente,
  tieneMencionFonetica,
} from "./monitoreos.service";

const base: EvaluacionVoz = {
  unico: false,
  puntajeTop: 0,
  margen: 0,
  exactoId: false,
  loteExacto: false,
  loteSubstring: false,
  empresaPts: 0,
  contenidoExacto: 0,
};

describe("compararEvaluacionesVoz (Parakeet vs Whisper)", () => {
  it("la resolución única manda sobre el puntaje", () => {
    const unico = { ...base, unico: true, puntajeTop: 5 };
    const conSugerencias = { ...base, puntajeTop: 9, margen: 4 };
    expect(compararEvaluacionesVoz(unico, conSugerencias)).toBeGreaterThan(0);
    expect(compararEvaluacionesVoz(conSugerencias, unico)).toBeLessThan(0);
  });

  it("sin únicos, manda el puntaje del mejor candidato", () => {
    const p = { ...base, puntajeTop: 6, margen: 1 };
    const w = { ...base, puntajeTop: 5, margen: 4 };
    expect(elegirMotorVoz(p, w)).toBe("parakeet");
  });

  it("a igual puntaje, manda el margen sobre el segundo", () => {
    const p = { ...base, puntajeTop: 5, margen: 3 };
    const w = { ...base, puntajeTop: 5, margen: 1 };
    expect(elegirMotorVoz(p, w)).toBe("parakeet");
  });

  it("a igual puntaje y margen, manda el nombre exacto de identificación", () => {
    // Caso #77: Parakeet "Hermelinda" vs Whisper "Melinda", mismo puntaje.
    const p = { ...base, puntajeTop: 1, exactoId: true };
    const w = { ...base, puntajeTop: 1 };
    expect(elegirMotorVoz(p, w)).toBe("parakeet");
    expect(elegirMotorVoz(w, p)).toBe("whisper");
  });

  it("a igual identificación, manda el contenido de catálogo reconocido", () => {
    const p = { ...base, puntajeTop: 1, contenidoExacto: 1 };
    const w = { ...base, puntajeTop: 1, contenidoExacto: 2 };
    expect(elegirMotorVoz(p, w)).toBe("whisper");
  });

  it("los flags de lote desempatan antes que la señal de empresa", () => {
    const conExacto = {
      ...base,
      puntajeTop: 4,
      loteSubstring: true,
      empresaPts: 3,
    };
    const conEmpresa = { ...base, puntajeTop: 4, loteExacto: true };
    expect(compararEvaluacionesVoz(conEmpresa, conExacto)).toBeGreaterThan(0);
  });

  it("empate total: gana Whisper", () => {
    expect(elegirMotorVoz({ ...base }, { ...base })).toBe("whisper");
    expect(compararEvaluacionesVoz({ ...base }, { ...base })).toBe(0);
  });
});

describe("parakeetSuficiente (saltar Whisper)", () => {
  it("el único siempre alcanza", () => {
    expect(parakeetSuficiente({ ...base, unico: true })).toBe(true);
  });

  it("líder fuerte con nombre exacto alcanza sin ser único", () => {
    expect(
      parakeetSuficiente({ ...base, exactoId: true, puntajeTop: 6, margen: 3 }),
    ).toBe(true);
  });

  it("sin nombre exacto no alcanza, aunque lidere fuerte", () => {
    expect(
      parakeetSuficiente({ ...base, puntajeTop: 7, margen: 4 }),
    ).toBe(false);
  });

  it("margen chico o puntaje bajo siguen comparando (caso #77)", () => {
    expect(
      parakeetSuficiente({ ...base, exactoId: true, puntajeTop: 6, margen: 2 }),
    ).toBe(false);
    expect(
      parakeetSuficiente({ ...base, exactoId: true, puntajeTop: 1, margen: 0 }),
    ).toBe(false);
  });
});

describe("expandirHotwords", () => {
  it("agrega unigramas de los nombres compuestos", () => {
    const out = expandirHotwords(["Ermelinda Perlo", "Lisandro Ribot", "Accatoli"]);
    expect(out).toContain("Ermelinda Perlo");
    expect(out).toContain("Ermelinda");
    expect(out).toContain("Perlo");
    expect(out).toContain("Lisandro");
    expect(out).toContain("Ribot");
    expect(out).toContain("Accatoli");
  });

  it("descarta vacíos y palabras de menos de 3 caracteres, sin duplicar", () => {
    const out = expandirHotwords(["La Rosa", "  ", "Rosa"]);
    expect(out).toEqual(["La Rosa", "Rosa"]);
  });
});

describe("tieneMencionFonetica", () => {
  it("la h muda no impide el match de token completo", () => {
    expect(tieneMencionFonetica("lote hermelinda", ["ermelinda", "perlo"])).toBe(true);
    expect(tieneMencionFonetica("lote melinda", ["ermelinda"])).toBe(false);
  });

  it("b/v y letras dobles colapsan igual", () => {
    expect(tieneMencionFonetica("campo veloto", ["bellotto"])).toBe(true);
    expect(tieneMencionFonetica("campo norte", ["bellotto"])).toBe(false);
  });
});

describe("contarContenidoExacto", () => {
  it("cuenta términos mencionados tal cual, sin duplicar", () => {
    expect(
      contarContenidoExacto("veo yuyo colorado, aplicar glifosato", [
        "Yuyo colorado",
        "Glifosato",
        "glifosato",
        "Amaranto",
      ]),
    ).toBe(2);
  });

  it("no cuenta menciones parciales ni texto vacío", () => {
    expect(contarContenidoExacto("veo yuyo", ["Yuyo colorado"])).toBe(0);
    expect(contarContenidoExacto("", ["Glifosato"])).toBe(0);
  });
});
