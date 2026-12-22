import { ApiProperty } from "@nestjs/swagger";
import { IsString, Matches, MaxLength } from "class-validator";

/**
 * Prefijo de los ítems de prueba generados por la corrida E2E
 * (ej: "E2E-mxyrk74", o "E2E-" para purgar todo lo generado).
 * El servicio revalida este formato como defensa en profundidad.
 */
export const PREFIJO_E2E_REGEX = /^E2E(-[A-Za-z0-9_-]*)?$/i;

export class LimpiarE2eDto {
  @ApiProperty({
    description:
      "Prefijo E2E de los ítems a borrar (ej: E2E-mxyrk74, o E2E- para todo lo generado)",
    example: "E2E-mxyrk74",
  })
  @IsString()
  @MaxLength(60)
  @Matches(PREFIJO_E2E_REGEX, {
    message: "prefijo inválido: debe empezar con E2E (ej: E2E-mxyrk74 o E2E-)",
  })
  prefijo: string;
}
