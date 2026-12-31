/*
 * tinyasr-cli: wrapper mínimo sobre la API C de tinyasr (Apache-2.0).
 * Uso: tinyasr-cli <modelo.tzf> <silero_vad.onnx> <lang> <audio.wav> [hilos]
 * Entrada: WAV PCM16 mono 16 kHz. Salida: texto transcripto por stdout.
 */
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "tinyasr.h"

static int leer_u16(const unsigned char *p) { return p[0] | (p[1] << 8); }
static uint32_t leer_u32(const unsigned char *p) {
  return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) |
         ((uint32_t)p[3] << 24);
}

/* Lee WAV PCM16 (mono o estéreo) y devuelve muestras float en [-1,1]. */
static float *leer_wav(const char *ruta, size_t *n_out, uint32_t *rate_out,
                       char *err, size_t err_len) {
  FILE *f = fopen(ruta, "rb");
  if (!f) {
    snprintf(err, err_len, "no se pudo abrir %s", ruta);
    return NULL;
  }
  fseek(f, 0, SEEK_END);
  long total = ftell(f);
  fseek(f, 0, SEEK_SET);
  unsigned char *buf = malloc(total > 0 ? total : 1);
  if (!buf || fread(buf, 1, total, f) != (size_t)total) {
    snprintf(err, err_len, "lectura incompleta");
    fclose(f);
    free(buf);
    return NULL;
  }
  fclose(f);
  if (total < 44 || memcmp(buf, "RIFF", 4) != 0 || memcmp(buf + 8, "WAVE", 4) != 0) {
    snprintf(err, err_len, "no es un WAV RIFF");
    free(buf);
    return NULL;
  }
  uint16_t canales = 1, bits = 16;
  uint32_t rate = 16000;
  const unsigned char *datos = NULL;
  uint32_t datos_len = 0;
  for (long pos = 12; pos + 8 <= total;) {
    uint32_t tam = leer_u32(buf + pos + 4);
    if (memcmp(buf + pos, "fmt ", 4) == 0 && tam >= 16) {
      canales = leer_u16(buf + pos + 10);
      rate = leer_u32(buf + pos + 12);
      bits = leer_u16(buf + pos + 22);
    } else if (memcmp(buf + pos, "data", 4) == 0) {
      datos = buf + pos + 8;
      datos_len = tam;
      break;
    }
    pos += 8 + tam + (tam & 1);
  }
  if (!datos || bits != 16 || canales < 1 || canales > 2) {
    snprintf(err, err_len, "WAV no soportado (se espera PCM16 mono/stéreo)");
    free(buf);
    return NULL;
  }
  size_t bytes_por_muestra = 2 * canales;
  size_t n = datos_len / bytes_por_muestra;
  float *samples = malloc(sizeof(float) * (n ? n : 1));
  for (size_t i = 0; i < n; i++) {
    const unsigned char *p = datos + i * bytes_por_muestra;
    int16_t v = (int16_t)leer_u16(p);
    samples[i] = v / 32768.0f;
  }
  free(buf);
  *n_out = n;
  *rate_out = rate;
  return samples;
}

static void imprimir_utf8(FILE *salida, uint32_t cp) {
  if (cp < 0x80) {
    fputc((int)cp, salida);
  } else if (cp < 0x800) {
    fputc(0xC0 | (cp >> 6), salida);
    fputc(0x80 | (cp & 0x3F), salida);
  } else if (cp < 0x10000) {
    fputc(0xE0 | (cp >> 12), salida);
    fputc(0x80 | ((cp >> 6) & 0x3F), salida);
    fputc(0x80 | (cp & 0x3F), salida);
  } else {
    fputc(0xF0 | (cp >> 18), salida);
    fputc(0x80 | ((cp >> 12) & 0x3F), salida);
    fputc(0x80 | ((cp >> 6) & 0x3F), salida);
    fputc(0x80 | (cp & 0x3F), salida);
  }
}

static const char *parsear_hex4(const char *p, uint32_t *cp) {
  uint32_t v = 0;
  for (int i = 0; i < 4; i++) {
    char c = p[i];
    v <<= 4;
    if (c >= '0' && c <= '9') v |= (uint32_t)(c - '0');
    else if (c >= 'a' && c <= 'f') v |= (uint32_t)(c - 'a' + 10);
    else if (c >= 'A' && c <= 'F') v |= (uint32_t)(c - 'A' + 10);
    else return p;
  }
  *cp = v;
  return p + 4;
}

/* Imprime el valor de cada clave "text" del JSON (con espacio entre piezas). */
static void imprimir_textos_json(const char *json, int *impreso_algo) {
  const char *p = json;
  while ((p = strstr(p, "\"text\"")) != NULL) {
    p = strchr(p + 6, ':');
    if (!p) return;
    p++;
    while (*p == ' ' || *p == '\t') p++;
    if (*p != '"') continue;
    p++;
    if (*impreso_algo) fputc(' ', stdout);
    *impreso_algo = 1;
    while (*p && *p != '"') {
      if (*p == '\\' && p[1]) {
        p++;
        switch (*p) {
          case 'n': fputc('\n', stdout); break;
          case 't': fputc('\t', stdout); break;
          case 'r': fputc('\r', stdout); break;
          case 'b': fputc('\b', stdout); break;
          case 'f': fputc('\f', stdout); break;
          case 'u': {
            uint32_t cp = 0;
            const char *q = parsear_hex4(p + 1, &cp);
            if (q != p + 1) {
              p = q - 1;
              if (cp >= 0xD800 && cp <= 0xDBFF && p[1] == '\\' && p[2] == 'u') {
                uint32_t lo = 0;
                const char *q2 = parsear_hex4(p + 3, &lo);
                if (q2 != p + 3 && lo >= 0xDC00 && lo <= 0xDFFF) {
                  cp = 0x10000 + ((cp - 0xD800) << 10) + (lo - 0xDC00);
                  p = q2 - 1;
                }
              }
              imprimir_utf8(stdout, cp);
            }
            break;
          }
          default: fputc(*p, stdout); break;
        }
        p++;
      } else {
        fputc((unsigned char)*p, stdout);
        p++;
      }
    }
    if (*p == '"') p++;
  }
}

int main(int argc, char **argv) {
  if (argc < 5) {
    fprintf(stderr,
            "uso: tinyasr-cli <modelo.tzf> <silero_vad.onnx> <lang> <audio.wav> [hilos]\n");
    return 64;
  }
  const char *modelo = argv[1];
  const char *vad = argv[2];
  const char *lang = argv[3];
  const char *wav = argv[4];
  uint32_t hilos = argc > 5 ? (uint32_t)atoi(argv[5]) : 4;

  char err[512] = {0};
  size_t n = 0;
  uint32_t rate = 0;
  float *samples = leer_wav(wav, &n, &rate, err, sizeof(err));
  if (!samples) {
    fprintf(stderr, "error leyendo WAV: %s\n", err);
    return 1;
  }
  if (rate != 16000) {
    fprintf(stderr, "error: se espera WAV a 16000 Hz (recibido %u)\n", rate);
    free(samples);
    return 1;
  }

  tinyasr_models *m = tinyasr_load_file(modelo, vad, err, sizeof(err));
  if (!m) {
    fprintf(stderr, "error cargando modelo: %s\n", err);
    free(samples);
    return 1;
  }
  tinyasr_set_threads(m, hilos);

  tinyasr_file *f = tinyasr_file_new(m, lang, 4, err, sizeof(err));
  if (!f) {
    fprintf(stderr, "error creando reconocimiento (%s): %s\n", lang, err);
    tinyasr_free(m);
    free(samples);
    return 1;
  }
  tinyasr_file_push(f, samples, n);
  free(samples);
  tinyasr_file_finish(f);

  int impreso = 0;
  const char *pieza;
  while ((pieza = tinyasr_file_next(f)) != NULL) {
    imprimir_textos_json(pieza, &impreso);
  }
  fputc('\n', stdout);
  tinyasr_file_free(f);
  tinyasr_free(m);
  return 0;
}
