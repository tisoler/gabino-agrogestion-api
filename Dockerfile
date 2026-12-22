# Dockerfile para gabino-agrogestion-api (NestJS Backend)

FROM node:24.22.3-alpine AS builder

WORKDIR /app

# Copiar archivos de dependencias
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

# Instalar pnpm
RUN npm install -g pnpm

# Instalar dependencias
RUN pnpm install --frozen-lockfile

# Copiar código fuente
COPY . .

# Compilar la aplicación
RUN pnpm run build

# Imagen de producción
FROM node:24.22.3-alpine

WORKDIR /app

# Binarios para el OCR de análisis de suelo (pdftoppm + tesseract español).
# Con reintentos: si falla la descarga del índice de Alpine (TLS/red), apk
# no tiene índice y TODOS los paquetes dan "no such package". Se reintenta
# 5 veces y se verifica que los binarios queden instalados; si se agotan los
# reintentos el build falla acá en vez de seguir sin OCR.
RUN ok=0; for i in 1 2 3 4 5; do \
      if apk add --no-cache poppler-utils tesseract-ocr tesseract-ocr-data-spa; then ok=1; break; fi; \
      echo "apk add intento $i fallido, reintentando en 10s..."; sleep 10; \
    done; \
    [ "$ok" = 1 ] && command -v pdftoppm && command -v tesseract

# Instalar pnpm
RUN npm install -g pnpm

# Copiar archivos de dependencias (incluye pnpm-workspace.yaml con allowBuilds)
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

# Instalar solo dependencias de producción
RUN pnpm install --prod --frozen-lockfile

# Copiar código compilado desde el builder
COPY --from=builder /app/dist ./dist

# Credenciales de Firebase Admin usadas en runtime
COPY --from=builder /app/firebase-service-account.json ./firebase-service-account.json
ENV FIREBASE_SERVICE_ACCOUNT_PATH=/app/firebase-service-account.json

# Exponer puerto
EXPOSE 3065

# Comando para iniciar la aplicación
CMD ["node", "dist/src/main.js"]
