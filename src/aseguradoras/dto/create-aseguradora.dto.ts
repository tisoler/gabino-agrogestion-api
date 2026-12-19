import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsIn, IsInt, IsOptional, IsString, MaxLength } from "class-validator";

export class CreateAseguradoraDto {
  @ApiProperty({ description: "Nombre de la empresa de seguros" })
  @IsString()
  @MaxLength(200)
  nombre: string;

  @ApiPropertyOptional({
    description:
      "Alcance: global (sys-admin) | asesor (todos sus productores) | empresa (un productor)",
    enum: ["global", "asesor", "empresa"],
  })
  @IsOptional()
  @IsIn(["global", "asesor", "empresa"])
  alcance?: "global" | "asesor" | "empresa";

  @ApiPropertyOptional({
    description: "UID del asesor (sólo sys-admin con alcance asesor)",
  })
  @IsOptional()
  @IsString()
  uidAsesor?: string;

  @ApiPropertyOptional({ description: "ID del productor (alcance empresa)" })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  idEmpresa?: number;
}
