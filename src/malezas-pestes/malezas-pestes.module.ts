import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { MalezaPeste } from "../entities/maleza-peste.entity";
import { MalezasPestesController } from "./malezas-pestes.controller";
import { MalezasPestesService } from "./malezas-pestes.service";
import { AuthModule } from "../auth/auth.module";
import { CacheModule } from "../cache/cache.module";

@Module({
  imports: [TypeOrmModule.forFeature([MalezaPeste]), AuthModule, CacheModule],
  controllers: [MalezasPestesController],
  providers: [MalezasPestesService],
  exports: [MalezasPestesService],
})
export class MalezasPestesModule {}
