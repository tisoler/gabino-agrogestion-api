import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsIn, IsOptional, IsString, MaxLength } from "class-validator";

export class CreateMalezaPesteDto {
  @ApiProperty({ description: "Nombre común (ej: Yuyo colorado)" })
  @IsString()
  @MaxLength(200)
  nombre: string;

  @ApiProperty({
    description: "Categoría del término",
    enum: ["maleza", "peste"],
  })
  @IsIn(["maleza", "peste"])
  categoria: "maleza" | "peste";

  @ApiPropertyOptional({ description: "Nombre científico / notas (opcional)" })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  descripcion?: string;
}
