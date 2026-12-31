import { ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";

export class UpdateMalezaPesteDto {
  @ApiPropertyOptional({ description: "Nombre común" })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  nombre?: string;

  @ApiPropertyOptional({
    description: "Categoría del término",
    enum: ["maleza", "peste"],
  })
  @IsOptional()
  @IsIn(["maleza", "peste"])
  categoria?: "maleza" | "peste";

  @ApiPropertyOptional({ description: "Nombre científico / notas" })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  descripcion?: string;

  @ApiPropertyOptional({ description: "Activa / inactiva" })
  @IsOptional()
  @IsBoolean()
  activo?: boolean;
}
