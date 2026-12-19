import { ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsIn, IsInt, IsNumber, IsOptional, Min } from "class-validator";

export class GuardarSeguroProduccionDto {
  @ApiPropertyOptional({
    description: "Tipo de cálculo: prima | costo_ha | kg_ha",
    enum: ["prima", "costo_ha", "kg_ha"],
  })
  @IsOptional()
  @IsIn(["prima", "costo_ha", "kg_ha"])
  tipo?: "prima" | "costo_ha" | "kg_ha" | null;

  @ApiPropertyOptional({ description: "Valor ingresado según el tipo" })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  valor?: number | null;

  @ApiPropertyOptional({ description: "ID de la empresa de seguros" })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  idAseguradora?: number | null;

  @ApiPropertyOptional({ description: "Quintales a asegurar" })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  qqAsegurados?: number | null;
}
