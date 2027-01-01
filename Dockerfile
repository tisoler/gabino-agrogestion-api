# Dockerfile para gabino-agrogestion-api (NestJS Backend)

FROM node:24.22.3-bookworm-slim AS builder

WORKDIR /app

# Copiar archivos de dependencias
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

# Instalar pnpm (pineado a la versión del campo packageManager)
RUN npm install -g pnpm@11.24.0

# Instalar dependencias. El cache mount persiste el store de pnpm entre
# builds en el mismo host: si la capa se invalida, no se re-descarga todo.
RUN --mount=type=cache,target=/root/.local/share/pnpm/store pnpm install --frozen-lockfile

# Copiar código fuente
COPY . .

# Compilar la aplicación
RUN pnpm run build

# Dejar sólo dependencias de producción para copiar a la imagen final:
# un solo install en todo el build (sin segundo install en runtime).
RUN pnpm prune --prod

# Imagen de producción. Debian (glibc), no Alpine (musl): el binario
# linux-x64 de sherpa-onnx (Parakeet) no corre en Alpine.
FROM node:24.22.3-bookworm-slim

WORKDIR /app

# Binarios para el OCR de análisis de suelo (pdftoppm + tesseract español)
# y ffmpeg para convertir el audio de los monitoreos (Parakeet).
# Con reintentos: si falla la descarga del índice de apt (TLS/red), no hay
# índice y TODOS los paquetes dan "no such package". Se reintenta 5 veces y
# se verifica que los binarios queden instalados; si se agotan los reintentos
# el build falla acá en vez de seguir sin OCR/ffmpeg.
RUN ok=0; for i in 1 2 3 4 5; do \
      if apt-get update && apt-get install -y --no-install-recommends poppler-utils tesseract-ocr tesseract-ocr-spa ffmpeg; then ok=1; break; fi; \
      echo "apt-get intento $i fallido, reintentando en 10s..."; sleep 10; \
    done; \
    [ "$ok" = 1 ] && command -v pdftoppm && command -v tesseract && command -v ffmpeg

# Sin install en runtime: se copia el árbol ya podado desde el builder
# (pnpm prune --prod). Sólo se necesita package.json como manifiesto.
COPY package.json ./
COPY --from=builder /app/node_modules ./node_modules

# Copiar código compilado desde el builder
COPY --from=builder /app/dist ./dist

# Credenciales de Firebase Admin usadas en runtime
COPY --from=builder /app/firebase-service-account.json ./firebase-service-account.json
ENV FIREBASE_SERVICE_ACCOUNT_PATH=/app/firebase-service-account.json

# Exponer puerto
EXPOSE 3065

# Comando para iniciar la aplicación
CMD ["node", "dist/main.js"]
