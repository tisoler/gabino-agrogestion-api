import { ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";

export class UpdateAseguradoraDto {
  @ApiPropertyOptional({ description: "Nombre de la empresa de seguros" })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  nombre?: string;

  @ApiPropertyOptional({ description: "Activa / inactiva" })
  @IsOptional()
  @IsBoolean()
  activo?: boolean;

  @ApiPropertyOptional({
    description: "Cambiar alcance (global | asesor | empresa)",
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
