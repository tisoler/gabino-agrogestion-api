import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { Cultivo } from "../entities/cultivo.entity";
import { Variedad } from "../entities/variedad.entity";
import { Labor } from "../entities/labor.entity";
import { Insumo } from "../entities/insumo.entity";
import { Costo } from "../entities/costo.entity";
import { Aseguradora } from "../entities/aseguradora.entity";
import { CategoriaInsumo } from "../entities/categoria-insumo.entity";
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
    ]),
    AuthModule,
    CacheModule,
  ],
  controllers: [LimpiezaController],
  providers: [LimpiezaService],
})
export class LimpiezaModule {}
