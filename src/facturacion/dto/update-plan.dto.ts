import { ApiProperty } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsArray,
  IsInt,
  IsNumber,
  IsOptional,
  Min,
  ValidateNested,
} from "class-validator";

export class SegmentoPlanDto {
  @ApiProperty({
    required: false,
    nullable: true,
    description:
      "Cantidad de producciones activas hasta la que aplica el precio. null = tramo abierto (último).",
    example: 3,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  hasta: number | null;

  @ApiProperty({
    description: "Cuota mensual en $ para el tramo.",
    example: 30000,
  })
  @IsNumber()
  @Min(0.01)
  precio: number;
}

export class UpdatePlanDto {
  @ApiProperty({
    description:
      "Segmentos del plan mensual, en orden. El último debe tener hasta=null.",
    type: [SegmentoPlanDto],
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SegmentoPlanDto)
  segmentos: SegmentoPlanDto[];
}
