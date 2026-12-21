import { ForbiddenException } from "@nestjs/common";
import { Roles } from "src/constantes";
import type { Lote } from "../entities/lote.entity";
import {
  anilloExterior,
  bboxDe,
  centroideDe,
  puntoEnAnillo,
  validarAccesoLote,
} from "./lote-geo.util";

const lote = (o: Partial<Record<string, unknown>> = {}): Lote =>
  ({ id: 7, idEmpresa: 3, ...o }) as unknown as Lote;

describe("validarAccesoLote", () => {
  it("sys-admin siempre puede", () => {
    expect(() =>
      validarAccesoLote(lote(), {
        id: "a",
        roles: [Roles.SYS_ADMIN],
        idEmpresas: [],
      }),
    ).not.toThrow();
  });

  it("usuario con la empresa en su lista puede", () => {
    expect(() =>
      validarAccesoLote(lote(), {
        id: "a",
        roles: [Roles.ASESOR],
        idEmpresas: [3],
      }),
    ).not.toThrow();
  });

  it("usuario sin la empresa recibe 403", () => {
    expect(() =>
      validarAccesoLote(lote(), {
        id: "a",
        roles: [Roles.ASESOR],
        idEmpresas: [9],
      }),
    ).toThrow(ForbiddenException);
    expect(() => validarAccesoLote(lote(), null)).toThrow(ForbiddenException);
  });
});

describe("geometria", () => {
  it("centroideDe usa el centroide guardado si existe", () => {
    expect(centroideDe(lote({ centroide: { lat: -33, lng: -60 } }))).toEqual({
      lat: -33,
      lng: -60,
    });
  });

  it("centroideDe promedia el anillo exterior del Polygon", () => {
    const c = centroideDe(
      lote({
        geometria: {
          type: "Polygon",
          coordinates: [
            [
              [0, 0],
              [2, 0],
              [2, 2],
              [0, 2],
            ],
          ],
        },
      }),
    );
    expect(c).toEqual({ lat: 1, lng: 1 });
  });

  it("anilloExterior soporta Point y MultiPolygon y devuelve [] si no hay geometría", () => {
    expect(anilloExterior({ type: "Point", coordinates: [-60, -33] })).toEqual([
      [-60, -33],
    ]);
    expect(
      anilloExterior({
        type: "MultiPolygon",
        coordinates: [
          [
            [
              [0, 0],
              [1, 0],
              [1, 1],
            ],
          ],
          [
            [
              [5, 5],
              [6, 5],
            ],
          ],
        ],
      }),
    ).toEqual([
      [0, 0],
      [1, 0],
      [1, 1],
    ]);
    expect(anilloExterior(null)).toEqual([]);
    expect(
      anilloExterior({ type: "LineString", coordinates: [[0, 0]] }),
    ).toEqual([]);
  });

  it("bboxDe calcula extremos y null si el anillo está vacío", () => {
    expect(bboxDe([])).toBeNull();
    expect(
      bboxDe([
        [0, 0],
        [2, 3],
        [-1, 1],
      ]),
    ).toEqual({ minLng: -1, minLat: 0, maxLng: 2, maxLat: 3 });
  });

  it("puntoEnAnillo detecta dentro/fuera con ray casting", () => {
    const cuadrado = [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ] as [number, number][];
    expect(puntoEnAnillo(5, 5, cuadrado)).toBe(true);
    expect(puntoEnAnillo(15, 5, cuadrado)).toBe(false);
    expect(puntoEnAnillo(5, -1, cuadrado)).toBe(false);
  });
});
