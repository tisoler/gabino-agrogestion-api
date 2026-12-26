import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { Cultivo } from "../entities/cultivo.entity";
import { Variedad } from "../entities/variedad.entity";
import { Labor } from "../entities/labor.entity";
import { Insumo } from "../entities/insumo.entity";
import { Costo } from "../entities/costo.entity";
import { Aseguradora } from "../entities/aseguradora.entity";
import { CategoriaInsumo } from "../entities/categoria-insumo.entity";
import { Lote } from "../entities/lote.entity";
import { Campo } from "../entities/campo.entity";
import { Empresa } from "../entities/empresa.entity";
import { AuthModule } from "../auth/auth.module";
import { CacheModule } from "../cache/cache.module";
import { LimpiezaController } from "./limpieza.controller";
import { LimpiezaService } from "./limpieza.service";

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Cultivo,
      Variedad,
      Labor,
      Insumo,
      Costo,
      Aseguradora,
      CategoriaInsumo,
      Lote,
      Campo,
      Empresa,
    ]),
    AuthModule,
    CacheModule,
  ],
  controllers: [LimpiezaController],
  providers: [LimpiezaService],
})
export class LimpiezaModule {}
