import { IsDateString, IsOptional, IsString, MaxLength } from "class-validator";
import { ApiProperty } from "@nestjs/swagger";

export class BalanceQueryDto {
  @ApiProperty({ required: false, example: "2026-01-01" })
  @IsOptional()
  @IsDateString()
  desde?: string;

  @ApiProperty({ required: false, example: "2026-12-31" })
  @IsOptional()
  @IsDateString()
  hasta?: string;

  @ApiProperty({
    required: false,
    description: "Periodo de campaña (ej: 2026/27). Vacío = todas.",
    example: "2026/27",
  })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  campania?: string;
}
