import { Injectable, UnauthorizedException } from "@nestjs/common";
import { PassportStrategy } from "@nestjs/passport";
import { Strategy } from "passport-custom";
import { ExtractJwt } from "passport-jwt";
import * as admin from "firebase-admin";
import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { Roles, tieneRolAsesor } from "src/constantes";
import { FirestoreCacheService } from "../../cache/firestore-cache.service";

type ServiceAccount = {
  project_id?: string;
  client_email?: string;
  private_key?: string;
  [key: string]: unknown;
};

function parsearServiceAccount(raw: string, origen: string): ServiceAccount {
  try {
    return JSON.parse(raw) as ServiceAccount;
  } catch {
    throw new Error(
      `La configuración de Firebase (${origen}) no es JSON válido`,
    );
  }
}

/**
 * Carga las credenciales en runtime, sin importar el JSON en compilación:
 * así `nest build` funciona en CI sin el archivo secreto.
 * Orden: FIREBASE_SERVICE_ACCOUNT_JSON, FIREBASE_SERVICE_ACCOUNT_PATH y
 * `firebase-service-account.json` (raíz del proyecto / salida compilada).
 */
function cargarServiceAccount(): ServiceAccount | undefined {
  const jsonEnv = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (jsonEnv) {
    return parsearServiceAccount(jsonEnv, "FIREBASE_SERVICE_ACCOUNT_JSON");
  }

  const rutas = [
    process.env.FIREBASE_SERVICE_ACCOUNT_PATH,
    join(process.cwd(), "firebase-service-account.json"),
    join(__dirname, "../../../firebase-service-account.json"),
    join(__dirname, "../../../../firebase-service-account.json"),
  ].filter((ruta): ruta is string => !!ruta);

  for (const ruta of rutas) {
    if (existsSync(ruta)) {
      return parsearServiceAccount(readFileSync(ruta, "utf8"), ruta);
    }
  }
  return undefined;
}

const serviceAccount = cargarServiceAccount();

if (!serviceAccount && process.env.NODE_ENV === "production") {
  throw new Error(
    "Falta la configuración de Firebase: definir FIREBASE_SERVICE_ACCOUNT_JSON, FIREBASE_SERVICE_ACCOUNT_PATH o firebase-service-account.json",
  );
}

if (!admin.apps.length) {
  admin.initializeApp({
    ...(serviceAccount
      ? { credential: admin.credential.cert(serviceAccount as any) }
      : {}),
    projectId: serviceAccount?.project_id ?? "gabino-agrogestion",
  });
}

@Injectable()
export class FirebaseStrategy extends PassportStrategy(Strategy, "firebase") {
  constructor(private readonly cache: FirestoreCacheService) {
    super();
  }

  async validate(req: any): Promise<any> {
    const fn = ExtractJwt.fromAuthHeaderAsBearerToken();
    const token = fn(req);

    if (!token) {
      throw new UnauthorizedException("Token no proporcionado");
    }
    try {
      const decodedUser = await admin.auth().verifyIdToken(token);
      const uid = decodedUser.uid;

      // Datos del usuario (idEmpresas + roles + permisos) cacheados por UID.
      const authData = await this.cache.getOrLoadAuth(uid);
      if (!authData) {
        throw new UnauthorizedException(
          "Usuario no configurado en el sistema (UID no encontrado en Firestore)",
        );
      }

      const { idEmpresas, roles, permisos, nombreUsuario } = authData;

      const isAsesor = tieneRolAsesor(roles);
      const isAdmin = roles.includes(Roles.SYS_ADMIN);

      // El header x-empresa-id es la "empresa actual" elegida en el FE.
      // Sólo se honra si el usuario la tiene en su idEmpresas (asesor / productor)
      // o si es admin (sys-admin, puede pedir cualquier empresa).
      const requestedEmpresaId = req.headers["x-empresa-id"];
      let currentEmpresaId: number | null = null;

      if (requestedEmpresaId) {
        const reqId = Number(requestedEmpresaId);
        if (Number.isFinite(reqId) && reqId > 0) {
          if (isAdmin) {
            currentEmpresaId = reqId;
          } else if (isAsesor || roles.includes(Roles.PRODUCTOR)) {
            if (idEmpresas.includes(reqId)) {
              currentEmpresaId = reqId;
            }
          }
        }
      }

      // Fallback a la primera empresa del usuario: sólo para no-admin.
      // Para admin, idEmpresas (si lo tiene poblado) se ignora: el admin
      // trabaja con la admin-toggle y nunca tiene "empresa actual" seleccionada.
      if (!isAdmin && currentEmpresaId === null && idEmpresas.length > 0) {
        currentEmpresaId = idEmpresas[0];
      }

      return {
        id: uid,
        firebaseUid: uid,
        // Nombre real (Firestore `nombre`), con fallbacks al display/email del token.
        nombreUsuario:
          nombreUsuario ?? decodedUser.name ?? decodedUser.email ?? uid,
        email: decodedUser.email,
        idEmpresas,
        currentEmpresaId,
        roles,
        permisos,
      };
    } catch (e) {
      if (e instanceof UnauthorizedException) throw e;
      console.error("Error en FirebaseStrategy:", e);
      throw new UnauthorizedException("Error al validar token de Firebase");
    }
  }
}
