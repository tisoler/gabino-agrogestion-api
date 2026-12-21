import { BadRequestException } from "@nestjs/common";
import { CotizacionesService } from "./cotizaciones.service";

const okResponse = (data: Record<string, unknown>): Response =>
  ({
    ok: true,
    status: 200,
    json: async () => data,
  }) as Response;

describe("CotizacionesService.getDolarBNA", () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it("parsea la respuesta y cachea por 1 hora", async () => {
    const svc = new CotizacionesService();
    global.fetch = jest
      .fn()
      .mockResolvedValue(
        okResponse({ casa: "mayorista", compra: 1000, venta: 1100 }),
      ) as never;
    const a = await svc.getDolarBNA();
    const b = await svc.getDolarBNA();
    expect(a).toMatchObject({ casa: "mayorista", compra: 1000, venta: 1100 });
    expect(b).toBe(a);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it("sin cache y con error de red lanza BadRequest", async () => {
    const svc = new CotizacionesService();
    global.fetch = jest.fn().mockRejectedValue(new Error("red")) as never;
    await expect(svc.getDolarBNA()).rejects.toBeInstanceOf(BadRequestException);
  });

  it("con cache vencido y error devuelve el cache previo", async () => {
    const svc = new CotizacionesService();
    global.fetch = jest
      .fn()
      .mockResolvedValue(
        okResponse({ casa: "mayorista", compra: 900, venta: 1000 }),
      ) as never;
    const primero = await svc.getDolarBNA();
    jest.spyOn(Date, "now").mockReturnValue(Date.now() + 2 * 60 * 60 * 1000);
    global.fetch = jest.fn().mockRejectedValue(new Error("red")) as never;
    await expect(svc.getDolarBNA()).resolves.toBe(primero);
  });
});
