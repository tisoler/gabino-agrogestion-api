import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { AuthModule } from "../auth/auth.module";
import { MonitoreoLote } from "../entities/monitoreo-lote.entity";
import { Campania } from "../entities/campania.entity";
import { Lote } from "../entities/lote.entity";
import { Insumo } from "../entities/insumo.entity";
import { PruebaAsrMedicion } from "../entities/prueba-asr-medicion.entity";
import { MalezaPeste } from "../entities/maleza-peste.entity";
import { MonitoreosController } from "./monitoreos.controller";
import { MonitoreosService } from "./monitoreos.service";
import { SherpaParakeetService } from "./sherpa-parakeet.service";
import { TranscripcionService } from "./transcripcion.service";
import { VozContenidoService } from "./voz-contenido.service";
import { PruebasController } from "../pruebas/pruebas.controller";
import { TinyAsrService } from "../pruebas/tinyasr.service";
import { SpacesService } from "../spaces/spaces.service";

@Module({
  imports: [
    TypeOrmModule.forFeature([
      MonitoreoLote,
      Campania,
      Lote,
      Insumo,
      PruebaAsrMedicion,
      MalezaPeste,
    ]),
    AuthModule,
  ],
  controllers: [MonitoreosController, PruebasController],
  providers: [
    MonitoreosService,
    SherpaParakeetService,
    TranscripcionService,
    VozContenidoService,
    TinyAsrService,
    SpacesService,
  ],
  exports: [MonitoreosService],
})
export class MonitoreosModule {}
