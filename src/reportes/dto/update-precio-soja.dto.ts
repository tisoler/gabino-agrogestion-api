import { ApiPropertyOptional } from "@nestjs/swagger";
import { IsNumber, IsOptional, Min } from "class-validator";

export class UpdatePrecioSojaDto {
  @ApiPropertyOptional({ description: "Precio Soja ($/qq) manual" })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  precioSojaQq?: number;
}
