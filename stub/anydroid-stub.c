/* AnyDroid stub: lanzador Windows real (Win32 GUI, sin consola).
 *
 * El .exe que genera AnyDroid es este stub + un ZIP payload anexado al final
 * (overlay, entradas stored sin comprimir). El payload lleva anydroid.cfg y:
 *   mode=web     -> web/ con la app web de la APK: se sirve en 127.0.0.1 y se
 *                   abre en el navegador. Sin emulador ni runtime Android.
 *   mode=android -> apks/ (base + splits) y obb/: se instalan y se abren en
 *                   el runtime Android del PC (emulador oficial, BlueStacks,
 *                   LDPlayer, MuMu, Nox...) via adb. NO es conversion nativa
 *                   ARM: eso no existe de forma general y no se finge.
 *
 * Compilar: ver build-stub.sh (mingw-w64, -mwindows).
 */
#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <commctrl.h>
#include <shellapi.h>
#include <shlobj.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <stdarg.h>

#define WM_AD_STATUS  (WM_APP + 1)
#define WM_AD_LOG     (WM_APP + 2)
#define WM_AD_PROGRESS (WM_APP + 3)
#define WM_AD_TITLE   (WM_APP + 4)
#define WM_AD_WEB     (WM_APP + 5)
#define WM_AD_DONE    (WM_APP + 6)
#define ID_BTN_OPEN   101
#define ID_BTN_CLOSE  102
#define ID_TIMER_CLOSE 1

static HWND g_hwnd = NULL, g_status = NULL, g_log = NULL, g_progress = NULL;
static HWND g_btnOpen = NULL, g_btnClose = NULL;
static wchar_t g_webUrl[160] = L"";
static wchar_t g_destDir[2048] = L"";

/* ---------- utilidades de texto ---------- */
static wchar_t *utf8ToWide(const char *s) {
  if (!s) s = "";
  int n = MultiByteToWideChar(CP_UTF8, 0, s, -1, NULL, 0);
  if (n <= 0) n = 1;
  wchar_t *out = (wchar_t *)malloc(n * sizeof(wchar_t));
  if (!out) return NULL;
  MultiByteToWideChar(CP_UTF8, 0, s, -1, out, n);
  return out;
}
static void postWide(UINT msg, wchar_t *text) {
  if (g_hwnd && text) PostMessageW(g_hwnd, msg, 0, (LPARAM)text);
  else free(text);
}
static void setStatus(const wchar_t *fmt, ...) {
  wchar_t buf[4096];
  va_list ap; va_start(ap, fmt);
  vsnwprintf(buf, 4096, fmt, ap);
  va_end(ap);
  buf[4095] = 0;
  size_t len = wcslen(buf) + 1;
  wchar_t *copy = (wchar_t *)malloc(len * sizeof(wchar_t));
  if (copy) { memcpy(copy, buf, len * sizeof(wchar_t)); postWide(WM_AD_STATUS, copy); }
}
static void logLine(const wchar_t *fmt, ...) {
  wchar_t buf[4096];
  va_list ap; va_start(ap, fmt);
  vsnwprintf(buf, 4096, fmt, ap);
  va_end(ap);
  buf[4095] = 0;
  size_t len = wcslen(buf) + 1;
  wchar_t *copy = (wchar_t *)malloc(len * sizeof(wchar_t));
  if (copy) { memcpy(copy, buf, len * sizeof(wchar_t)); postWide(WM_AD_LOG, copy); }
}
static void logUtf8(const char *text) {
  if (!text || !*text) return;
  wchar_t *w = utf8ToWide(text);
  if (w) postWide(WM_AD_LOG, w);
}
static void setProgress(int pct) {
  if (g_hwnd) PostMessageW(g_hwnd, WM_AD_PROGRESS, (WPARAM)pct, 0);
}

/* ---------- CRC32 ---------- */
static uint32_t crcTable[256];
static int crcReady = 0;
static uint32_t crc32Update(uint32_t crc, const unsigned char *buf, size_t len) {
  if (!crcReady) {
    for (uint32_t n = 0; n < 256; n++) {
      uint32_t c = n;
      for (int k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320u ^ (c >> 1)) : (c >> 1);
      crcTable[n] = c;
    }
    crcReady = 1;
  }
  uint32_t c = crc ^ 0xffffffffu;
  for (size_t i = 0; i < len; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >> 8);
  return c ^ 0xffffffffu;
}

/* ---------- overlay ZIP (payload anexado al .exe) ---------- */
typedef struct {
  char *name;
  uint32_t method, crc;
  uint64_t compSize, size, localOffset;
} ZipEntry;

typedef struct {
  FILE *f;
  ZipEntry *entries;
  int count;
  uint64_t zipStart;    /* donde empieza el ZIP dentro del .exe */
  uint64_t payloadSize; /* tamano total del ZIP anexado */
} Overlay;

static uint16_t le16(const unsigned char *p) { return (uint16_t)(p[0] | (p[1] << 8)); }
static uint32_t le32(const unsigned char *p) {
  return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}
static uint64_t le64(const unsigned char *p) {
  return (uint64_t)le32(p) | ((uint64_t)le32(p + 4) << 32);
}
static int readAt(FILE *f, uint64_t off, void *buf, size_t n) {
  if (_fseeki64(f, (int64_t)off, SEEK_SET) != 0) return 0;
  return fread(buf, 1, n, f) == n;
}

/* Localiza el EOCD (con ZIP64) al final del propio ejecutable y parsea el
   directorio central. Los offsets del ZIP son relativos a zipStart. */
static int openOverlay(Overlay *ov) {
  memset(ov, 0, sizeof(*ov));
  wchar_t exePath[2048];
  if (!GetModuleFileNameW(NULL, exePath, 2048)) return 0;
  ov->f = _wfopen(exePath, L"rb");
  if (!ov->f) return 0;
  if (_fseeki64(ov->f, 0, SEEK_END) != 0) return 0;
  int64_t fileSize = _ftelli64(ov->f);
  if (fileSize < 22) return 0;
  uint64_t tailSize = fileSize < (22 + 65536) ? (uint64_t)fileSize : (22 + 65536);
  uint64_t tailOff = (uint64_t)fileSize - tailSize;
  unsigned char *tail = (unsigned char *)malloc((size_t)tailSize);
  if (!tail || !readAt(ov->f, tailOff, tail, (size_t)tailSize)) { free(tail); return 0; }
  int64_t eocd = -1;
  for (int64_t i = (int64_t)tailSize - 22; i >= 0; i--) {
    if (le32(tail + i) == 0x06054b50u &&
        tailOff + (uint64_t)i + 22 + le16(tail + i + 20) == (uint64_t)fileSize) { eocd = i; break; }
  }
  if (eocd < 0) { free(tail); return 0; }
  uint64_t eocdPos = tailOff + (uint64_t)eocd;
  uint64_t count = le16(tail + eocd + 10);
  uint64_t cdSize = le32(tail + eocd + 12);
  uint64_t cdOffset = le32(tail + eocd + 16);
  uint64_t cdEnd;
  if (count == 0xffff || cdSize == 0xffffffffull || cdOffset == 0xffffffffull) {
    /* ZIP64: localizador (20 B) justo antes del EOCD y registro (56 B) antes */
    if (eocd < 20 || le32(tail + eocd - 20) != 0x07064b50u) { free(tail); return 0; }
    int64_t rec = -1;
    if (eocd >= 76 && le32(tail + eocd - 76) == 0x06064b50u) rec = eocd - 76;
    else {
      for (int64_t i = eocd - 20 - 56; i >= 0; i--) {
        if (le32(tail + i) == 0x06064b50u) { rec = i; break; }
      }
    }
    if (rec < 0) { free(tail); return 0; }
    count = le64(tail + rec + 32);
    cdSize = le64(tail + rec + 40);
    cdOffset = le64(tail + rec + 48);
    cdEnd = tailOff + (uint64_t)rec;
  } else {
    cdEnd = eocdPos;
  }
  free(tail);
  if (cdEnd < cdSize + cdOffset) return 0;
  ov->zipStart = cdEnd - cdSize - cdOffset;
  ov->payloadSize = (uint64_t)fileSize - ov->zipStart;
  if (count > 1000000) return 0;
  ov->entries = (ZipEntry *)calloc((size_t)(count ? count : 1), sizeof(ZipEntry));
  if (!ov->entries) return 0;
  uint64_t p = ov->zipStart + cdOffset;
  for (uint64_t i = 0; i < count; i++) {
    unsigned char head[46];
    if (!readAt(ov->f, p, head, 46) || le32(head) != 0x02014b50u) return 0;
    ZipEntry *e = &ov->entries[ov->count];
    e->method = le16(head + 10);
    e->crc = le32(head + 16);
    e->compSize = le32(head + 20);
    e->size = le32(head + 24);
    uint16_t nameLen = le16(head + 28), extraLen = le16(head + 30), commentLen = le16(head + 32);
    e->localOffset = le32(head + 42);
    e->name = (char *)malloc(nameLen + 1);
    if (!e->name || !readAt(ov->f, p + 46, e->name, nameLen)) return 0;
    e->name[nameLen] = 0;
    if (e->size == 0xffffffffull || e->compSize == 0xffffffffull || e->localOffset == 0xffffffffull) {
      unsigned char *extra = (unsigned char *)malloc(extraLen ? extraLen : 1);
      if (extra && readAt(ov->f, p + 46 + nameLen, extra, extraLen)) {
        uint32_t q = 0;
        while (q + 4 <= extraLen) {
          uint16_t xid = le16(extra + q), xlen = le16(extra + q + 2);
          if (xid == 0x0001) {
            uint32_t r = q + 4;
            if (e->size == 0xffffffffull) { e->size = le64(extra + r); r += 8; }
            if (e->compSize == 0xffffffffull) { e->compSize = le64(extra + r); r += 8; }
            if (e->localOffset == 0xffffffffull) { e->localOffset = le64(extra + r); r += 8; }
            break;
          }
          q += 4 + xlen;
        }
      }
      free(extra);
    }
    ov->count++;
    p += 46 + nameLen + extraLen + commentLen;
  }
  return ov->count > 0;
}

static ZipEntry *findEntry(Overlay *ov, const char *name) {
  for (int i = 0; i < ov->count; i++)
    if (strcmp(ov->entries[i].name, name) == 0) return &ov->entries[i];
  return NULL;
}
/* Offset absoluto de los datos de una entrada (stored). */
static int entryDataOffset(Overlay *ov, ZipEntry *e, uint64_t *out) {
  unsigned char head[30];
  uint64_t local = ov->zipStart + e->localOffset;
  if (!readAt(ov->f, local, head, 30) || le32(head) != 0x04034b50u) return 0;
  *out = local + 30 + le16(head + 26) + le16(head + 28);
  return 1;
}
static char *extractEntryToMemory(Overlay *ov, ZipEntry *e, size_t maxSize) {
  if (e->method != 0 || e->size > maxSize) return NULL;
  uint64_t dataOff;
  if (!entryDataOffset(ov, e, &dataOff)) return NULL;
  char *buf = (char *)malloc((size_t)e->size + 1);
  if (!buf || !readAt(ov->f, dataOff, buf, (size_t)e->size)) { free(buf); return NULL; }
  buf[e->size] = 0;
  if (crc32Update(0, (unsigned char *)buf, (size_t)e->size) != e->crc) { free(buf); return NULL; }
  return buf;
}

/* ---------- config anydroid.cfg (clave=valor) ---------- */
typedef struct {
  char mode[16], app[512], slug[160], package[256], activity[512], webroot[256];
  char **apks; int apkCount, apkCap;
  char **obbLocal, **obbInstall; int obbCount, obbCap;
  uint32_t cfgCrc;
} Config;

static void pushStr(char ***arr, int *count, int *cap, const char *s) {
  if (*count >= *cap) {
    *cap = *cap ? *cap * 2 : 8;
    *arr = (char **)realloc(*arr, *cap * sizeof(char *));
  }
  (*arr)[(*count)++] = _strdup(s);
}
static void parseConfig(const char *text, Config *cfg) {
  memset(cfg, 0, sizeof(*cfg));
  strcpy(cfg->webroot, "web");
  char *copy = _strdup(text);
  char *save = NULL;
  for (char *line = strtok_s(copy, "\r\n", &save); line; line = strtok_s(NULL, "\r\n", &save)) {
    char *eq = strchr(line, '=');
    if (!eq) continue;
    *eq = 0;
    const char *key = line, *val = eq + 1;
    if (!strcmp(key, "mode")) strncpy(cfg->mode, val, sizeof(cfg->mode) - 1);
    else if (!strcmp(key, "app")) strncpy(cfg->app, val, sizeof(cfg->app) - 1);
    else if (!strcmp(key, "slug")) strncpy(cfg->slug, val, sizeof(cfg->slug) - 1);
    else if (!strcmp(key, "package")) strncpy(cfg->package, val, sizeof(cfg->package) - 1);
    else if (!strcmp(key, "activity")) strncpy(cfg->activity, val, sizeof(cfg->activity) - 1);
    else if (!strcmp(key, "webroot")) strncpy(cfg->webroot, val, sizeof(cfg->webroot) - 1);
    else if (!strcmp(key, "apk")) pushStr(&cfg->apks, &cfg->apkCount, &cfg->apkCap, val);
    else if (!strcmp(key, "obb")) {
      char *bar = strchr(val, '|');
      if (bar) {
        *bar = 0;
        pushStr(&cfg->obbLocal, &cfg->obbCount, &cfg->obbCap, val);
        int c = cfg->obbCount - 1, cap2 = cfg->obbCap;
        /* obbInstall crece en paralelo usando su propio contador temporal */
        cfg->obbInstall = (char **)realloc(cfg->obbInstall, cfg->obbCap * sizeof(char *));
        cfg->obbInstall[c] = _strdup(bar + 1);
        (void)cap2;
      }
    }
  }
  free(copy);
  if (!cfg->slug[0]) strcpy(cfg->slug, "app");
  if (!cfg->app[0]) strcpy(cfg->app, cfg->slug);
}

/* ---------- extraccion del payload ---------- */
static int safeRelPath(const char *name) {
  if (!name || !*name) return 0;
  if (name[0] == '/' || name[0] == '\\') return 0;
  if (strchr(name, ':')) return 0; /* rutas absolutas / drive */
  const char *p = name;
  while (*p) {
    const char *slash = strchr(p, '/');
    size_t len = slash ? (size_t)(slash - p) : strlen(p);
    if (len == 2 && p[0] == '.' && p[1] == '.') return 0;
    if (!slash) break;
    p = slash + 1;
  }
  return 1;
}
static void joinWide(wchar_t *out, size_t cap, const wchar_t *a, const wchar_t *b) {
  wcsncpy(out, a, cap - 1); out[cap - 1] = 0;
  size_t len = wcslen(out);
  if (len && out[len - 1] != L'\\' && len + 1 < cap) { out[len++] = L'\\'; out[len] = 0; }
  wcsncat(out, b, cap - wcslen(out) - 1);
}
/* Ruta destino de una entrada del payload (relativa, saneada). */
static int destPathFor(const char *entryName, wchar_t *out, size_t cap) {
  if (!safeRelPath(entryName)) return 0;
  wchar_t *rel = utf8ToWide(entryName);
  if (!rel) return 0;
  for (wchar_t *p = rel; *p; p++) if (*p == L'/') *p = L'\\';
  joinWide(out, cap, g_destDir, rel);
  free(rel);
  return 1;
}
static void ensureParentDir(const wchar_t *filePath) {
  wchar_t dir[2048];
  wcsncpy(dir, filePath, 2047); dir[2047] = 0;
  wchar_t *slash = wcsrchr(dir, L'\\');
  if (slash) { *slash = 0; SHCreateDirectoryExW(NULL, dir, NULL); }
}

static int extractPayload(Overlay *ov, Config *cfg) {
  /* destino: %LOCALAPPDATA%\AnyDroid\<slug>-<crc del cfg> */
  wchar_t base[1024] = L"";
  if (!GetEnvironmentVariableW(L"LOCALAPPDATA", base, 1024) || !base[0]) {
    wchar_t profile[1024] = L"";
    GetEnvironmentVariableW(L"USERPROFILE", profile, 1024);
    joinWide(base, 1024, profile, L"AppData\\Local");
  }
  wchar_t slugW[256], folder[512];
  wchar_t *slugTmp = utf8ToWide(cfg->slug);
  wcsncpy(slugW, slugTmp ? slugTmp : L"app", 255); slugW[255] = 0;
  free(slugTmp);
  for (wchar_t *p = slugW; *p; p++)
    if (wcschr(L"\\/:*?\"<>|", *p)) *p = L'-';
  swprintf(folder, 512, L"AnyDroid\\%ls-%08x", slugW, cfg->cfgCrc);
  joinWide(g_destDir, 2048, base, folder);
  SHCreateDirectoryExW(NULL, g_destDir, NULL);

  wchar_t marker[2048];
  joinWide(marker, 2048, g_destDir, L".anydroid-ok");
  FILE *mf = _wfopen(marker, L"rb");
  if (mf) {
    unsigned long long savedSize = 0; unsigned savedCrc = 0;
    int ok = fscanf(mf, "%llu %x", &savedSize, &savedCrc) == 2;
    fclose(mf);
    wchar_t cfgPath[2048];
    joinWide(cfgPath, 2048, g_destDir, L"anydroid.cfg");
    if (ok && savedSize == ov->payloadSize && savedCrc == cfg->cfgCrc &&
        GetFileAttributesW(cfgPath) != INVALID_FILE_ATTRIBUTES) {
      logLine(L"Ya estaba extraido en %ls (mismo payload), no se repite.", g_destDir);
      setProgress(100);
      return 1;
    }
  }

  uint64_t total = 0, done = 0;
  for (int i = 0; i < ov->count; i++) total += ov->entries[i].size;
  {
    wchar_t *appW = utf8ToWide(cfg->app);
    setStatus(L"Extrayendo %ls…", appW ? appW : L"la app");
    free(appW);
  }
  unsigned char *chunk = (unsigned char *)malloc(65536);
  if (!chunk) return 0;
  for (int i = 0; i < ov->count; i++) {
    ZipEntry *e = &ov->entries[i];
    size_t nameLen = strlen(e->name);
    if (nameLen && e->name[nameLen - 1] == '/') continue; /* directorio */
    if (e->method != 0) {
      logLine(L"Error: la entrada %s usa compresion no soportada (%u).", e->name, e->method);
      free(chunk); return 0;
    }
    wchar_t dest[2048];
    if (!destPathFor(e->name, dest, 2048)) {
      logLine(L"Error: ruta no segura en el payload: %s", e->name);
      free(chunk); return 0;
    }
    uint64_t dataOff;
    if (!entryDataOffset(ov, e, &dataOff) ||
        _fseeki64(ov->f, (int64_t)dataOff, SEEK_SET) != 0) {
      logLine(L"Error: no se pudo leer %s dentro del .exe.", e->name);
      free(chunk); return 0;
    }
    ensureParentDir(dest);
    FILE *out = _wfopen(dest, L"wb");
    if (!out) {
      logLine(L"Error: no se pudo crear %ls.", dest);
      free(chunk); return 0;
    }
    uint64_t left = e->compSize;
    uint32_t crc = 0;
    int failed = 0;
    while (left > 0) {
      size_t want = left > 65536 ? 65536 : (size_t)left;
      size_t got = fread(chunk, 1, want, ov->f);
      if (!got) { failed = 1; break; }
      if (fwrite(chunk, 1, got, out) != got) { failed = 1; break; }
      crc = crc32Update(crc, chunk, got);
      left -= got; done += got;
      if (total) setProgress((int)(done * 100 / total));
    }
    fclose(out);
    if (failed || crc != e->crc) {
      logLine(L"Error: %s no paso la comprobacion CRC (archivo danado).", e->name);
      DeleteFileW(dest);
      free(chunk); return 0;
    }
  }
  free(chunk);
  mf = _wfopen(marker, L"wb");
  if (mf) { fprintf(mf, "%llu %08x\n", ov->payloadSize, cfg->cfgCrc); fclose(mf); }
  setProgress(100);
  logLine(L"Extraido en %ls.", g_destDir);
  return 1;
}

/* ---------- modo web: servidor HTTP local ---------- */
static wchar_t g_webRoot[2048] = L"";
static const char *mimeFor(const wchar_t *path) {
  const wchar_t *dot = wcsrchr(path, L'.');
  if (!dot) return "application/octet-stream";
  struct { const wchar_t *ext; const char *mime; } map[] = {
    {L".html", "text/html; charset=utf-8"}, {L".htm", "text/html; charset=utf-8"},
    {L".css", "text/css"}, {L".js", "text/javascript"}, {L".mjs", "text/javascript"},
    {L".json", "application/json"}, {L".map", "application/json"},
    {L".png", "image/png"}, {L".jpg", "image/jpeg"}, {L".jpeg", "image/jpeg"},
    {L".gif", "image/gif"}, {L".svg", "image/svg+xml"}, {L".webp", "image/webp"},
    {L".ico", "image/x-icon"}, {L".woff", "font/woff"}, {L".woff2", "font/woff2"},
    {L".ttf", "font/ttf"}, {L".otf", "font/otf"}, {L".mp3", "audio/mpeg"},
    {L".wav", "audio/wav"}, {L".ogg", "audio/ogg"}, {L".mp4", "video/mp4"},
    {L".webm", "video/webm"}, {L".wasm", "application/wasm"},
    {L".txt", "text/plain; charset=utf-8"}, {L".xml", "application/xml"},
    {NULL, NULL}
  };
  for (int i = 0; map[i].ext; i++)
    if (_wcsicmp(dot, map[i].ext) == 0) return map[i].mime;
  return "application/octet-stream";
}
static void sendAll(SOCKET s, const char *buf, size_t len) {
  while (len > 0) {
    int sent = send(s, buf, (int)(len > 65536 ? 65536 : len), 0);
    if (sent <= 0) return;
    buf += sent; len -= (size_t)sent;
  }
}
static DWORD WINAPI httpClientThread(LPVOID param) {
  SOCKET s = (SOCKET)(uintptr_t)param;
  DWORD timeout = 5000;
  setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, (const char *)&timeout, sizeof(timeout));
  char req[16384];
  int used = 0;
  while (used < (int)sizeof(req) - 1) {
    int n = recv(s, req + used, (int)sizeof(req) - 1 - used, 0);
    if (n <= 0) break;
    used += n; req[used] = 0;
    if (strstr(req, "\r\n\r\n")) break;
  }
  req[used] = 0;
  char method[16] = "", rawPath[4096] = "";
  if (sscanf(req, "%15s %4095s", method, rawPath) != 2 ||
      (strcmp(method, "GET") && strcmp(method, "HEAD"))) {
    const char *r = "HTTP/1.1 405 Method Not Allowed\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
    sendAll(s, r, strlen(r)); closesocket(s); return 0;
  }
  char *q = strchr(rawPath, '?'); if (q) *q = 0;
  q = strchr(rawPath, '#'); if (q) *q = 0;
  /* decodificar %XX */
  char path[4096]; size_t pi = 0;
  for (size_t i = 0; rawPath[i] && pi < sizeof(path) - 1; i++) {
    if (rawPath[i] == '%' && rawPath[i + 1] && rawPath[i + 2]) {
      char hex[3] = {rawPath[i + 1], rawPath[i + 2], 0};
      path[pi++] = (char)strtol(hex, NULL, 16);
      i += 2;
    } else path[pi++] = rawPath[i];
  }
  path[pi] = 0;
  for (size_t i = 0; path[i]; i++) if (path[i] == '\\') path[i] = '/';
  const char *rel = path[0] == '/' ? path + 1 : path;
  int bad = strchr(path, ':') != NULL;
  if (!bad) { /* ningun componente .. */
    const char *p = rel;
    while (*p && !bad) {
      const char *slash = strchr(p, '/');
      size_t len = slash ? (size_t)(slash - p) : strlen(p);
      if (len == 2 && p[0] == '.' && p[1] == '.') bad = 1;
      if (!slash) break;
      p = slash + 1;
    }
  }
  wchar_t filePath[2048];
  int found = 0;
  if (!bad) {
    char relBuf[4096];
    strncpy(relBuf, rel, sizeof(relBuf) - 1); relBuf[sizeof(relBuf) - 1] = 0;
    if (!relBuf[0] || relBuf[strlen(relBuf) - 1] == '/')
      strncat(relBuf, "index.html", sizeof(relBuf) - strlen(relBuf) - 1);
    wchar_t *relW = utf8ToWide(relBuf);
    if (relW) {
      for (wchar_t *p = relW; *p; p++) if (*p == L'/') *p = L'\\';
      joinWide(filePath, 2048, g_webRoot, relW);
      free(relW);
      DWORD attr = GetFileAttributesW(filePath);
      if (attr != INVALID_FILE_ATTRIBUTES && (attr & FILE_ATTRIBUTE_DIRECTORY)) {
        wchar_t withIndex[2048];
        joinWide(withIndex, 2048, filePath, L"index.html");
        wcsncpy(filePath, withIndex, 2047); filePath[2047] = 0;
        attr = GetFileAttributesW(filePath);
      }
      found = attr != INVALID_FILE_ATTRIBUTES && !(attr & FILE_ATTRIBUTE_DIRECTORY);
    }
  }
  if (!found) {
    const char *body = "404 - No encontrado (AnyDroid)";
    char head[256];
    int hn = snprintf(head, sizeof(head),
      "HTTP/1.1 404 Not Found\r\nContent-Type: text/plain; charset=utf-8\r\n"
      "Content-Length: %zu\r\nConnection: close\r\n\r\n", strlen(body));
    sendAll(s, head, (size_t)hn);
    if (!strcmp(method, "GET")) sendAll(s, body, strlen(body));
    closesocket(s); return 0;
  }
  HANDLE fh = CreateFileW(filePath, GENERIC_READ, FILE_SHARE_READ, NULL,
                          OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
  if (fh == INVALID_HANDLE_VALUE) { closesocket(s); return 0; }
  LARGE_INTEGER fsize;
  GetFileSizeEx(fh, &fsize);
  char head[512];
  int hn = snprintf(head, sizeof(head),
    "HTTP/1.1 200 OK\r\nContent-Type: %s\r\nContent-Length: %lld\r\n"
    "Cache-Control: no-cache\r\nConnection: close\r\n\r\n",
    mimeFor(filePath), (long long)fsize.QuadPart);
  sendAll(s, head, (size_t)hn);
  if (!strcmp(method, "GET")) {
    char buf[65536]; DWORD read = 0;
    while (ReadFile(fh, buf, sizeof(buf), &read, NULL) && read > 0)
      sendAll(s, buf, read);
  }
  CloseHandle(fh);
  closesocket(s);
  return 0;
}
static int runWebMode(Config *cfg) {
  wchar_t *webrootW = utf8ToWide(cfg->webroot[0] ? cfg->webroot : "web");
  joinWide(g_webRoot, 2048, g_destDir, webrootW ? webrootW : L"web");
  free(webrootW);
  WSADATA wsa;
  if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) {
    setStatus(L"Error: no se pudo iniciar la red local (Winsock).");
    return 0;
  }
  SOCKET listenSock = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
  struct sockaddr_in addr;
  memset(&addr, 0, sizeof(addr));
  addr.sin_family = AF_INET;
  addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK); /* solo 127.0.0.1 */
  addr.sin_port = 0;                             /* puerto efimero */
  if (listenSock == INVALID_SOCKET ||
      bind(listenSock, (struct sockaddr *)&addr, sizeof(addr)) != 0 ||
      listen(listenSock, 32) != 0) {
    setStatus(L"Error: no se pudo abrir el servidor local.");
    return 0;
  }
  int addrLen = sizeof(addr);
  getsockname(listenSock, (struct sockaddr *)&addr, &addrLen);
  swprintf(g_webUrl, 160, L"http://127.0.0.1:%u/", ntohs(addr.sin_port));
  wchar_t *appW = utf8ToWide(cfg->app);
  setStatus(L"%ls esta corriendo en tu navegador, sin emulador. "
            L"Cierra esta ventana para parar el servidor local.", appW);
  free(appW);
  logLine(L"Servidor local en %ls (solo tu PC, nada sale a internet).", g_webUrl);
  if (g_hwnd) PostMessageW(g_hwnd, WM_AD_WEB, 0, 0);
  ShellExecuteW(NULL, L"open", g_webUrl, NULL, NULL, SW_SHOWNORMAL);
  for (;;) {
    SOCKET client = accept(listenSock, NULL, NULL);
    if (client == INVALID_SOCKET) break;
    HANDLE th = CreateThread(NULL, 0, httpClientThread, (LPVOID)(uintptr_t)client, 0, NULL);
    if (th) CloseHandle(th);
    else closesocket(client);
  }
  return 1;
}

/* ---------- modo android: adb + runtime del PC ---------- */
static int fileExistsW(const wchar_t *path) {
  DWORD a = GetFileAttributesW(path);
  return a != INVALID_FILE_ATTRIBUTES && !(a & FILE_ATTRIBUTE_DIRECTORY);
}
static int tryCandidate(wchar_t *out, size_t cap, const wchar_t *dir, const wchar_t *rel) {
  if (!dir || !*dir) return 0;
  joinWide(out, cap, dir, rel);
  return fileExistsW(out);
}
static int findAdb(wchar_t *out, size_t cap) {
  if (SearchPathW(NULL, L"adb.exe", NULL, (DWORD)cap, out, NULL) && fileExistsW(out)) return 1;
  wchar_t env[1024];
  const wchar_t *envNames[] = {L"LOCALAPPDATA", L"ANDROID_HOME", L"ANDROID_SDK_ROOT", NULL};
  const wchar_t *sdkRels[] = {L"Android\\Sdk\\platform-tools\\adb.exe",
                              L"platform-tools\\adb.exe", L"platform-tools\\adb.exe", NULL};
  for (int i = 0; envNames[i]; i++) {
    if (GetEnvironmentVariableW(envNames[i], env, 1024) &&
        tryCandidate(out, cap, env, sdkRels[i])) return 1;
  }
  if (GetEnvironmentVariableW(L"USERPROFILE", env, 1024) &&
      tryCandidate(out, cap, env, L"AppData\\Local\\Android\\Sdk\\platform-tools\\adb.exe")) return 1;
  /* emuladores comunes */
  const wchar_t *emuRels[] = {
    L"BlueStacks_nxt\\HD-Adb.exe", L"BlueStacks\\HD-Adb.exe",
    L"LDPlayer\\LDPlayer9\\adb.exe", L"LDPlayer\\LDPlayer4\\adb.exe",
    L"Netease\\MuMuPlayer-12.0\\shell\\adb.exe",
    L"Netease\\MuMuPlayerGlobal-12.0\\shell\\adb.exe",
    L"Nox\\bin\\nox_adb.exe", NULL
  };
  const wchar_t *pfNames[] = {L"ProgramFiles", L"ProgramFiles(x86)", NULL};
  for (int i = 0; pfNames[i]; i++) {
    if (!GetEnvironmentVariableW(pfNames[i], env, 1024)) continue;
    for (int j = 0; emuRels[j]; j++)
      if (tryCandidate(out, cap, env, emuRels[j])) return 1;
  }
  const wchar_t *fixed[] = {L"C:\\LDPlayer\\LDPlayer9\\adb.exe",
                            L"C:\\LDPlayer\\LDPlayer4\\adb.exe", NULL};
  for (int i = 0; fixed[i]; i++)
    if (fileExistsW(fixed[i])) { wcsncpy(out, fixed[i], cap - 1); out[cap - 1] = 0; return 1; }
  return 0;
}

/* Ejecuta adb capturando su salida (sin ventana de consola). timeoutMs<=0: sin limite. */
static int runAdb(const wchar_t *adb, const wchar_t *args, DWORD timeoutMs,
                  char **outText, int *exitCode) {
  *outText = NULL; *exitCode = -1;
  wchar_t cmd[8192];
  swprintf(cmd, 8192, L"\"%ls\" %ls", adb, args);
  SECURITY_ATTRIBUTES sa = {sizeof(sa), NULL, TRUE};
  HANDLE readPipe = NULL, writePipe = NULL;
  if (!CreatePipe(&readPipe, &writePipe, &sa, 0)) return 0;
  SetHandleInformation(readPipe, HANDLE_FLAG_INHERIT, 0);
  STARTUPINFOW si; PROCESS_INFORMATION pi;
  memset(&si, 0, sizeof(si)); memset(&pi, 0, sizeof(pi));
  si.cb = sizeof(si);
  si.dwFlags = STARTF_USESTDHANDLES;
  si.hStdOutput = writePipe; si.hStdError = writePipe;
  si.hStdInput = GetStdHandle(STD_INPUT_HANDLE);
  BOOL ok = CreateProcessW(NULL, cmd, NULL, NULL, TRUE, CREATE_NO_WINDOW,
                           NULL, NULL, &si, &pi);
  CloseHandle(writePipe);
  if (!ok) { CloseHandle(readPipe); return 0; }
  size_t cap = 65536, used = 0;
  char *buf = (char *)malloc(cap);
  DWORD start = GetTickCount();
  int timedOut = 0;
  for (;;) {
    DWORD avail = 0;
    if (PeekNamedPipe(readPipe, NULL, 0, NULL, &avail, NULL) && avail > 0) {
      if (used + avail + 1 > cap) {
        while (used + avail + 1 > cap) cap *= 2;
        buf = (char *)realloc(buf, cap);
      }
      DWORD got = 0;
      if (ReadFile(readPipe, buf + used, avail, &got, NULL)) used += got;
    }
    DWORD wait = WaitForSingleObject(pi.hProcess, 100);
    if (wait == WAIT_OBJECT_0) {
      /* drenar lo que quede */
      for (;;) {
        DWORD avail2 = 0;
        if (!PeekNamedPipe(readPipe, NULL, 0, NULL, &avail2, NULL) || !avail2) break;
        if (used + avail2 + 1 > cap) { while (used + avail2 + 1 > cap) cap *= 2; buf = (char *)realloc(buf, cap); }
        DWORD got = 0;
        if (!ReadFile(readPipe, buf + used, avail2, &got, NULL) || !got) break;
        used += got;
      }
      break;
    }
    if (timeoutMs && GetTickCount() - start > timeoutMs) {
      timedOut = 1;
      TerminateProcess(pi.hProcess, 1);
      WaitForSingleObject(pi.hProcess, 3000);
      break;
    }
  }
  DWORD code = 0;
  GetExitCodeProcess(pi.hProcess, &code);
  *exitCode = timedOut ? -2 : (int)code;
  CloseHandle(pi.hProcess); CloseHandle(pi.hThread); CloseHandle(readPipe);
  if (buf) { buf[used] = 0; *outText = buf; }
  return 1;
}
static void logAdbOutput(char *text) {
  if (!text) return;
  /* quitar lineas vacias del principio/final para el log breve */
  while (*text == '\r' || *text == '\n' || *text == ' ') text++;
  size_t len = strlen(text);
  while (len && (text[len - 1] == '\r' || text[len - 1] == '\n' || text[len - 1] == ' '))
    text[--len] = 0;
  if (*text) logUtf8(text);
}
static int deviceReady(const wchar_t *adb) {
  char *out = NULL; int code = 0;
  if (!runAdb(adb, L"devices", 15000, &out, &code) || !out) { free(out); return 0; }
  int ready = strstr(out, "\tdevice") != NULL;
  free(out);
  return ready;
}
static int bootCompleted(const wchar_t *adb) {
  char *out = NULL; int code = 0;
  if (!runAdb(adb, L"shell getprop sys.boot_completed", 10000, &out, &code) || !out) {
    free(out); return 0;
  }
  int done = strstr(out, "1") != NULL;
  free(out);
  return done;
}
static void appendQuoted(wchar_t *buf, size_t cap, const wchar_t *path) {
  wcsncat(buf, L" \"", cap - wcslen(buf) - 1);
  wcsncat(buf, path, cap - wcslen(buf) - 1);
  wcsncat(buf, L"\"", cap - wcslen(buf) - 1);
}

static int runAndroidMode(Config *cfg) {
  wchar_t *appW = utf8ToWide(cfg->app);
  setStatus(L"Buscando tu runtime Android para abrir %ls…", appW);
  wchar_t adb[2048];
  if (!findAdb(adb, 2048)) {
    setStatus(L"Falta el runtime Android en este PC. Tus archivos ya estan extraidos en %ls.", g_destDir);
    logLine(L"No se encontro adb (Android Studio / platform-tools / emulador).");
    logLine(L"Instala el runtime oficial gratuito, abre su emulador y vuelve a ejecutar este .exe: funcionara sin reinstalar nada mas.");
    int answer = MessageBoxW(g_hwnd,
      L"Esta app es nativa de Android: para abrirla en el PC hace falta un runtime Android "
      L"(el emulador oficial de Android Studio es gratuito). No se ha encontrado adb en este PC.\n\n"
      L"¿Quieres abrir la descarga oficial de Android Studio / platform-tools?\n\n"
      L"Despues de instalarlo y arrancar un emulador, vuelve a ejecutar este .exe y la app se instalara y abrira sola.",
      L"AnyDroid: falta el runtime Android", MB_YESNO | MB_ICONINFORMATION);
    if (answer == IDYES)
      ShellExecuteW(NULL, L"open",
        L"https://developer.android.com/tools/releases/platform-tools",
        NULL, NULL, SW_SHOWNORMAL);
    free(appW);
    return 0;
  }
  logLine(L"adb encontrado: %ls", adb);

  if (!deviceReady(adb)) {
    setStatus(L"No hay ningun Android arrancado todavia. Probando puertos locales conocidos…");
    const int ports[] = {58526, 5555, 62001, 21503, 7555, 0};
    for (int i = 0; ports[i] && !deviceReady(adb); i++) {
      wchar_t args[128];
      swprintf(args, 128, L"connect 127.0.0.1:%d", ports[i]);
      char *out = NULL; int code = 0;
      logLine(L"Probando adb connect 127.0.0.1:%d …", ports[i]);
      runAdb(adb, args, 4000, &out, &code);
      logAdbOutput(out); free(out);
    }
  }
  if (!deviceReady(adb)) {
    /* emulador de Android Studio con algun AVD creado: lanzarlo y esperar */
    wchar_t localApp[1024] = L"", emulator[2048], avdDir[2048], profile[1024] = L"";
    GetEnvironmentVariableW(L"LOCALAPPDATA", localApp, 1024);
    GetEnvironmentVariableW(L"USERPROFILE", profile, 1024);
    joinWide(emulator, 2048, localApp, L"Android\\Sdk\\emulator\\emulator.exe");
    joinWide(avdDir, 2048, profile, L".android\\avd\\*.ini");
    WIN32_FIND_DATAW fd;
    HANDLE find = FindFirstFileW(avdDir, &fd);
    if (fileExistsW(emulator) && find != INVALID_HANDLE_VALUE) {
      wchar_t avdName[256];
      wcsncpy(avdName, fd.cFileName, 255); avdName[255] = 0;
      wchar_t *dot = wcsrchr(avdName, L'.'); if (dot) *dot = 0;
      FindClose(find);
      wchar_t cmd[4096];
      swprintf(cmd, 4096, L"\"%ls\" -avd \"%ls\"", emulator, avdName);
      STARTUPINFOW si; PROCESS_INFORMATION pi;
      memset(&si, 0, sizeof(si)); memset(&pi, 0, sizeof(pi));
      si.cb = sizeof(si);
      setStatus(L"Arrancando el emulador de Android Studio (%ls)… puede tardar un minuto.", avdName);
      logLine(L"Lanzando emulador %ls y esperando a que arranque (hasta 120 s).", avdName);
      if (CreateProcessW(NULL, cmd, NULL, NULL, FALSE, 0, NULL, NULL, &si, &pi)) {
        CloseHandle(pi.hProcess); CloseHandle(pi.hThread);
        DWORD start = GetTickCount();
        while (GetTickCount() - start < 120000) {
          if (deviceReady(adb) && bootCompleted(adb)) break;
          Sleep(3000);
          setProgress((int)((GetTickCount() - start) * 100 / 120000));
        }
      }
    } else if (find != INVALID_HANDLE_VALUE) FindClose(find);
  }
  if (!deviceReady(adb)) {
    setStatus(L"No hay ningun Android disponible. Abre tu emulador y vuelve a ejecutar este .exe.");
    logLine(L"Sin dispositivo: abre el emulador de Android Studio (o BlueStacks/LDPlayer/MuMu/Nox), espera a que arranque del todo y vuelve a ejecutar este .exe.");
    MessageBoxW(g_hwnd,
      L"No hay ningun Android arrancado en este PC.\n\n"
      L"1. Abre tu emulador: Android Studio (Device Manager), BlueStacks, LDPlayer, MuMu o Nox.\n"
      L"2. Espera a que Android arranque del todo.\n"
      L"3. Vuelve a ejecutar este .exe: instalara la app y la abrira sola.",
      L"AnyDroid: abre tu emulador", MB_OK | MB_ICONINFORMATION);
    free(appW);
    return 0;
  }
  /* si el emulador aun esta arrancando, darle un margen */
  for (int i = 0; i < 20 && !bootCompleted(adb); i++) Sleep(3000);

  /* instalar: una APK o base+splits juntos */
  wchar_t args[8192];
  if (cfg->apkCount > 1) wcsncpy(args, L"install-multiple -r -g", 8191);
  else wcsncpy(args, L"install -r -g", 8191);
  args[8191] = 0;
  for (int i = 0; i < cfg->apkCount; i++) {
    wchar_t dest[2048];
    if (!destPathFor(cfg->apks[i], dest, 2048)) {
      logLine(L"Error: ruta de APK no segura: %s", cfg->apks[i]);
      free(appW); return 0;
    }
    appendQuoted(args, 8192, dest);
  }
  setStatus(L"Instalando %ls en tu runtime Android…", appW);
  setProgress(50);
  char *out = NULL; int code = 0;
  runAdb(adb, args, 30 * 60 * 1000, &out, &code);
  logAdbOutput(out);
  int installed = code == 0 && out && strstr(out, "Success") != NULL;
  free(out);
  if (!installed) {
    setStatus(L"La instalacion ha fallado. El error exacto de adb esta en el registro de abajo.");
    logLine(L"adb salio con codigo %d. Suele ser: emulador sin arrancar del todo, app incompatible con esa version de Android, o firma distinta a la ya instalada (desinstala la anterior).", code);
    free(appW);
    return 0;
  }
  setProgress(80);

  /* OBB: copiar cada uno a su ruta en /sdcard/ */
  for (int i = 0; i < cfg->obbCount; i++) {
    wchar_t dest[2048];
    if (!destPathFor(cfg->obbLocal[i], dest, 2048)) continue;
    char install[1024];
    strncpy(install, cfg->obbInstall[i], sizeof(install) - 1); install[sizeof(install) - 1] = 0;
    char *slash = strrchr(install, '/');
    wchar_t wargs[4096];
    if (slash) {
      *slash = 0;
      wchar_t *dirW = utf8ToWide(install);
      swprintf(wargs, 4096, L"shell mkdir -p /sdcard/%ls", dirW);
      free(dirW);
      char *o2 = NULL; int c2 = 0;
      runAdb(adb, wargs, 30000, &o2, &c2); logAdbOutput(o2); free(o2);
      *slash = '/';
    }
    wchar_t *installW = utf8ToWide(install);
    setStatus(L"Copiando datos OBB (%d/%d)…", i + 1, cfg->obbCount);
    swprintf(wargs, 4096, L"push \"%ls\" \"/sdcard/%ls\"", dest, installW);
    free(installW);
    char *o3 = NULL; int c3 = 0;
    runAdb(adb, wargs, 30 * 60 * 1000, &o3, &c3);
    logAdbOutput(o3);
    if (c3 != 0) logLine(L"Aviso: el OBB %s no se pudo copiar (codigo %d); la app puede pedir descargar datos.", cfg->obbLocal[i], c3);
    free(o3);
  }

  /* abrir la app */
  setStatus(L"Abriendo %ls…", appW);
  wchar_t launchArgs[2048];
  if (cfg->activity[0] && cfg->package[0]) {
    wchar_t *pkgW = utf8ToWide(cfg->package);
    wchar_t *actW = utf8ToWide(cfg->activity);
    /* activity ya viene como com.paquete.Actividad o .Actividad */
    if (cfg->activity[0] == '.')
      swprintf(launchArgs, 2048, L"shell am start -n %ls/%ls", pkgW, actW);
    else
      swprintf(launchArgs, 2048, L"shell am start -n %ls/%ls", pkgW, actW);
    free(pkgW); free(actW);
  } else {
    wchar_t *pkgW = utf8ToWide(cfg->package);
    swprintf(launchArgs, 2048,
             L"shell monkey -p %ls -c android.intent.category.LAUNCHER 1", pkgW);
    free(pkgW);
  }
  out = NULL; code = 0;
  runAdb(adb, launchArgs, 60000, &out, &code);
  logAdbOutput(out);
  int launched = !(out && (strstr(out, "Error") || strstr(out, "error:")));
  free(out);
  if (!launched) {
    setStatus(L"Instalada, pero no se pudo abrir automaticamente. Buscala en el emulador y abrela a mano.");
    free(appW);
    return 0;
  }
  setProgress(100);
  setStatus(L"%ls esta abierto en tu runtime Android. Esta ventana se cierra sola.", appW);
  logLine(L"Listo: instalado y abierto. La proxima vez, doble clic otra vez y entra directo.");
  if (g_hwnd) PostMessageW(g_hwnd, WM_AD_DONE, 0, 0);
  free(appW);
  return 1;
}

/* ---------- hilo trabajador ---------- */
static DWORD WINAPI workerThread(LPVOID param) {
  (void)param;
  Overlay ov;
  if (!openOverlay(&ov)) {
    setStatus(L"Este .exe no lleva ninguna app dentro (payload no encontrado). Genera el .exe otra vez desde AnyDroid.");
    logLine(L"Sin payload ZIP anexado: este lanzador solo, sin app, no puede abrir nada.");
    return 0;
  }
  ZipEntry *cfgEntry = findEntry(&ov, "anydroid.cfg");
  char *cfgText = cfgEntry ? extractEntryToMemory(&ov, cfgEntry, 1024 * 1024) : NULL;
  if (!cfgText) {
    setStatus(L"Payload danado: falta anydroid.cfg o no paso el CRC. Genera el .exe otra vez desde AnyDroid.");
    return 0;
  }
  Config cfg;
  parseConfig(cfgText, &cfg);
  cfg.cfgCrc = cfgEntry->crc;
  free(cfgText);
  wchar_t *appW = utf8ToWide(cfg.app);
  if (appW) {
    wchar_t title[600];
    swprintf(title, 600, L"%ls — AnyDroid", appW);
    size_t len = wcslen(title) + 1;
    wchar_t *copy = (wchar_t *)malloc(len * sizeof(wchar_t));
    if (copy) { memcpy(copy, title, len * sizeof(wchar_t)); postWide(WM_AD_TITLE, copy); }
    free(appW);
  }
  if (!extractPayload(&ov, &cfg)) {
    setStatus(L"No se pudo extraer la app. Mira el registro de abajo.");
    return 0;
  }
  if (strcmp(cfg.mode, "web") == 0) runWebMode(&cfg);
  else runAndroidMode(&cfg);
  return 0;
}

/* ---------- ventana ---------- */
static LRESULT CALLBACK wndProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
  switch (msg) {
    case WM_AD_STATUS: {
      wchar_t *text = (wchar_t *)lParam;
      SetWindowTextW(g_status, text);
      free(text);
      return 0;
    }
    case WM_AD_TITLE: {
      wchar_t *text = (wchar_t *)lParam;
      SetWindowTextW(hwnd, text);
      free(text);
      return 0;
    }
    case WM_AD_LOG: {
      wchar_t *text = (wchar_t *)lParam;
      int len = GetWindowTextLengthW(g_log);
      SendMessageW(g_log, EM_SETSEL, len, len);
      if (len > 0) SendMessageW(g_log, EM_REPLACESEL, FALSE, (LPARAM)L"\r\n");
      /* el log puede traer \n sueltos de adb: normalizar a \r\n */
      for (wchar_t *p = text; *p; p++) if (*p == L'\n' && (p == text || p[-1] != L'\r')) *p = L'\n';
      SendMessageW(g_log, EM_REPLACESEL, FALSE, (LPARAM)text);
      SendMessageW(g_log, EM_SCROLLCARET, 0, 0);
      free(text);
      return 0;
    }
    case WM_AD_PROGRESS:
      SendMessageW(g_progress, PBM_SETPOS, wParam, 0);
      return 0;
    case WM_AD_WEB:
      EnableWindow(g_btnOpen, TRUE);
      ShowWindow(g_btnOpen, SW_SHOW);
      return 0;
    case WM_AD_DONE:
      SetTimer(hwnd, ID_TIMER_CLOSE, 5000, NULL);
      return 0;
    case WM_TIMER:
      if (wParam == ID_TIMER_CLOSE) { KillTimer(hwnd, ID_TIMER_CLOSE); DestroyWindow(hwnd); }
      return 0;
    case WM_COMMAND:
      if (LOWORD(wParam) == ID_BTN_OPEN && g_webUrl[0])
        ShellExecuteW(NULL, L"open", g_webUrl, NULL, NULL, SW_SHOWNORMAL);
      else if (LOWORD(wParam) == ID_BTN_CLOSE)
        DestroyWindow(hwnd);
      return 0;
    case WM_SIZE: {
      int w = LOWORD(lParam), h = HIWORD(lParam);
      MoveWindow(g_status, 16, 14, w - 32, 44, TRUE);
      MoveWindow(g_progress, 16, 62, w - 32, 18, TRUE);
      MoveWindow(g_log, 16, 90, w - 32, h - 90 - 52, TRUE);
      MoveWindow(g_btnOpen, 16, h - 44, 200, 32, TRUE);
      MoveWindow(g_btnClose, w - 116, h - 44, 100, 32, TRUE);
      return 0;
    }
    case WM_DESTROY:
      PostQuitMessage(0);
      return 0;
  }
  return DefWindowProcW(hwnd, msg, wParam, lParam);
}

int WINAPI WinMain(HINSTANCE hInst, HINSTANCE hPrev, LPSTR cmdLine, int showCmd) {
  (void)hPrev; (void)cmdLine;
  INITCOMMONCONTROLSEX icc = {sizeof(icc), ICC_PROGRESS_CLASS};
  InitCommonControlsEx(&icc);
  WNDCLASSW wc;
  memset(&wc, 0, sizeof(wc));
  wc.lpfnWndProc = wndProc;
  wc.hInstance = hInst;
  wc.hIcon = LoadIconW(hInst, MAKEINTRESOURCEW(1));
  if (!wc.hIcon) wc.hIcon = LoadIconW(NULL, MAKEINTRESOURCEW(32512));
  wc.hCursor = LoadCursorW(NULL, MAKEINTRESOURCEW(32512));
  wc.hbrBackground = (HBRUSH)(COLOR_WINDOW + 1);
  wc.lpszClassName = L"AnyDroidStub";
  RegisterClassW(&wc);
  g_hwnd = CreateWindowExW(0, L"AnyDroidStub", L"AnyDroid",
    WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_SIZEBOX,
    CW_USEDEFAULT, CW_USEDEFAULT, 560, 400, NULL, NULL, hInst, NULL);
  if (!g_hwnd) return 1;
  HFONT font = CreateFontW(-16, 0, 0, 0, FW_NORMAL, FALSE, FALSE, FALSE,
    DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS,
    CLEARTYPE_QUALITY, DEFAULT_PITCH | FF_DONTCARE, L"Segoe UI");
  g_status = CreateWindowExW(0, L"STATIC", L"Preparando…",
    WS_CHILD | WS_VISIBLE | SS_LEFT, 16, 14, 512, 44, g_hwnd, NULL, hInst, NULL);
  g_progress = CreateWindowExW(0, PROGRESS_CLASSW, NULL,
    WS_CHILD | WS_VISIBLE | PBS_SMOOTH, 16, 62, 512, 18, g_hwnd, NULL, hInst, NULL);
  SendMessageW(g_progress, PBM_SETRANGE, 0, MAKELPARAM(0, 100));
  g_log = CreateWindowExW(WS_EX_CLIENTEDGE, L"EDIT", L"",
    WS_CHILD | WS_VISIBLE | ES_MULTILINE | ES_READONLY | WS_VSCROLL | ES_AUTOVSCROLL,
    16, 90, 512, 250, g_hwnd, NULL, hInst, NULL);
  g_btnOpen = CreateWindowExW(0, L"BUTTON", L"Abrir en el navegador",
    WS_CHILD | WS_DISABLED, 16, 352, 200, 32, g_hwnd,
    (HMENU)(uintptr_t)ID_BTN_OPEN, hInst, NULL);
  g_btnClose = CreateWindowExW(0, L"BUTTON", L"Cerrar",
    WS_CHILD | WS_VISIBLE, 444, 352, 100, 32, g_hwnd,
    (HMENU)(uintptr_t)ID_BTN_CLOSE, hInst, NULL);
  HWND controls[] = {g_status, g_progress, g_log, g_btnOpen, g_btnClose};
  for (int i = 0; i < 5; i++) SendMessageW(controls[i], WM_SETFONT, (WPARAM)font, TRUE);
  ShowWindow(g_hwnd, showCmd);
  UpdateWindow(g_hwnd);
  HANDLE worker = CreateThread(NULL, 0, workerThread, NULL, 0, NULL);
  if (worker) CloseHandle(worker);
  MSG msg;
  while (GetMessageW(&msg, NULL, 0, 0) > 0) {
    TranslateMessage(&msg);
    DispatchMessageW(&msg);
  }
  /* cerrar la ventana para el servidor web y cualquier espera */
  ExitProcess(0);
  return 0;
}
