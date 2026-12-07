/**
 * Cliente server-side de la API Mi Correo Negocios (MiCorreo v1 — Correo Argentino).
 *
 * ⚠️ SOLO SERVER-SIDE. Usa credenciales secretas (MCN_API_USER / MCN_API_PASSWORD /
 * MCN_CUSTOMER_ID). NUNCA importar desde un componente cliente ni exponer estas
 * env vars con prefijo NEXT_PUBLIC_.
 *
 * Flujo de la API (verificado contra apiMiCorreo.pdf v2025-01-14 + prueba en vivo):
 *   1) POST /token   — Basic Auth base64(userToken:passwordToken) → { token, expire }
 *                      El token es un JWT Bearer que vive ~2,5 h. Se cachea en memoria.
 *   2) POST /rates   — Bearer + { customerId, postalCodeOrigin, postalCodeDestination,
 *                      deliveredType?, dimensions:{ weight(g), height, width, length(cm) } }
 *                      Omitiendo deliveredType devuelve AMBAS (D=domicilio y S=sucursal).
 *   3) GET /agencies — Bearer + ?customerId&provinceCode&services → sucursales de una
 *                      provincia (código, dirección, CPA, coordenadas, horarios). El
 *                      `code` es el que pide /shipping/import en `shipping.agency`.
 *
 * Gotchas ya contemplados:
 *   - El campo es `deliveredType` (con "ed") en /rates.
 *   - `customerId` es string con ceros a la izquierda: nunca parsearlo a número.
 *   - Pesos y dimensiones son ENTEROS. Peso en gramos (1–25000), dims en cm (máx 150).
 *   - Errores de negocio pueden venir con HTTP 400/402 y { code, message }.
 */

const BASE = (process.env.MCN_API_BASE || "https://api.correoargentino.com.ar/micorreo/v1").replace(
  /\/+$/,
  "",
);
const USER = (process.env.MCN_API_USER || "").trim();
const PASSWORD = (process.env.MCN_API_PASSWORD || "").trim();
const CUSTOMER_ID = (process.env.MCN_CUSTOMER_ID || "").trim();

/** true si están las 3 credenciales necesarias para cotizar con la API real. */
export function correoConfigurado(): boolean {
  return Boolean(USER && PASSWORD && CUSTOMER_ID);
}

export type RateCorreo = {
  deliveredType: "D" | "S";
  productType: string;
  productName: string;
  price: number;
  deliveryTimeMin: number;
  deliveryTimeMax: number;
};

/**
 * fetch con hasta 2 reintentos si falla la CONEXIÓN (no ante un error HTTP). La API
 * de Correo corta conexiones de vez en cuando → "fetch failed" (ECONNRESET) en
 * ~150 ms. Visto el 2026-12-07, intermitente: la cotización caía al estimado y la
 * sucursal quedaba sin verificar. Con un solo reintento a veces fallaban los dos
 * (había más de una conexión cortada en el pool). Todas las llamadas que lo usan
 * son idempotentes. No reintenta si se venció el tope de tiempo (`signal`).
 */
async function fetchCorreo(url: string, init: RequestInit): Promise<Response> {
  for (let intento = 0; ; intento++) {
    try {
      return await fetch(url, init);
    } catch (err) {
      if (init.signal?.aborted || intento >= 2) throw err;
      await new Promise((r) => setTimeout(r, 150 * (intento + 1)));
    }
  }
}

// ─── Cache del token JWT en memoria del módulo ───────────────────────────────
// Persiste entre requests en el mismo runtime (warm lambda de Vercel). En cold
// start se pide uno nuevo. Renovamos con 60 s de colchón antes del expire.
let tokenCache: { token: string; expMs: number } | null = null;
let tokenInFlight: Promise<string> | null = null;

async function fetchToken(): Promise<string> {
  const basic = Buffer.from(`${USER}:${PASSWORD}`).toString("base64");
  const r = await fetchCorreo(`${BASE}/token`, {
    method: "POST",
    headers: { Authorization: `Basic ${basic}`, Accept: "application/json" },
    // POST sin body, según la doc oficial.
    // Con tope: si Correo acepta la conexión y no contesta, el checkout no puede
    // quedar esperando hasta el límite de la función.
    signal: AbortSignal.timeout(8_000),
  });
  if (!r.ok) throw new Error(`token_http_${r.status}`);
  const data = (await r.json().catch(() => ({}))) as { token?: string; expire?: string; expires?: string };
  const token = String(data?.token || "");
  if (!token) throw new Error("token_vacio");

  // `expire` viene como "YYYY-MM-DD HH:mm:ss" (hora local AR, -03:00). Parsear
  // defensivo; si falla, asumir 2 h de vida (conservador vs los ~2,5 h reales).
  let expMs = Date.now() + 2 * 60 * 60 * 1000;
  const expStr = String(data?.expire || data?.expires || "").trim();
  if (expStr) {
    const parsed = Date.parse(expStr.replace(" ", "T") + "-03:00");
    if (!Number.isNaN(parsed)) expMs = parsed;
  }
  tokenCache = { token, expMs };
  return token;
}

async function obtenerToken(): Promise<string> {
  const now = Date.now();
  if (tokenCache && tokenCache.expMs > now + 60_000) return tokenCache.token;
  // Coalescer llamadas concurrentes: si ya hay un /token en vuelo, reusarlo.
  if (!tokenInFlight) {
    tokenInFlight = fetchToken().finally(() => {
      tokenInFlight = null;
    });
  }
  return tokenInFlight;
}

/** Sucursal tal como viene de GET /agencies (sin los datos de contacto del encargado). */
export type AgenciaCorreo = {
  code: string;
  name: string;
  streetName: string;
  streetNumber: string;
  locality: string;
  city: string;
  provinceCode: string;
  postalCode: string;
  lat: number | null;
  lng: number | null;
  hours: Record<string, { start?: string; end?: string } | null> | null;
  nearBy: string[];
};

/**
 * Sucursales donde se puede RETIRAR un envío en una provincia (GET /agencies con
 * services=pickup_availability). `provinceCode` es la letra de Correo (B, C, X…).
 * Lanza Error si la API falla — el caller decide qué hacer. La respuesta de Buenos
 * Aires pesa ~1 MB: no se cachea en el Data Cache de Next (`no-store`), la cachea
 * en memoria @/lib/sucursales-correo.
 */
export async function obtenerAgenciasCorreo(provinceCode: string): Promise<AgenciaCorreo[]> {
  if (!correoConfigurado()) throw new Error("correo_no_configurado");
  const q = new URLSearchParams({
    customerId: CUSTOMER_ID,
    provinceCode,
    services: "pickup_availability",
  });
  const pedir = async (token: string) =>
    fetchCorreo(`${BASE}/agencies?${q}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
    });
  let r = await pedir(await obtenerToken());
  if (r.status === 401) {
    // Token vencido antes de lo que decía `expire`: pedir uno nuevo y reintentar una vez.
    tokenCache = null;
    r = await pedir(await obtenerToken());
  }
  const data = (await r.json().catch(() => null)) as unknown;
  // Una lista VACÍA también es un error: toda provincia tiene sucursales, y
  // aceptarla dejaba sin retiro en sucursal a esa provincia por 12 h (caché).
  if (!r.ok || !Array.isArray(data) || data.length === 0) throw new Error(`agencies_http_${r.status}`);

  const txt = (v: unknown) => String(v ?? "").trim();
  const num = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) && n !== 0 ? n : null;
  };
  type AgenciaApi = {
    code?: unknown;
    name?: unknown;
    status?: unknown;
    services?: { pickupAvailability?: boolean } | null;
    location?: {
      address?: Record<string, unknown> | null;
      latitude?: unknown;
      longitude?: unknown;
    } | null;
    hours?: AgenciaCorreo["hours"];
    nearByPostalCode?: unknown;
  };
  const lista = (data as AgenciaApi[])
    .filter(
      (a) =>
        a &&
        txt(a.code) &&
        (!a.status || txt(a.status).toUpperCase() === "ACTIVE") &&
        a.services?.pickupAvailability !== false,
    )
    .map((a) => {
      const dir = a.location?.address || {};
      return {
        code: txt(a.code).toUpperCase(),
        name: txt(a.name),
        streetName: txt(dir.streetName),
        streetNumber: txt(dir.streetNumber),
        locality: txt(dir.locality),
        city: txt(dir.city),
        provinceCode: txt(dir.provinceCode).toUpperCase(),
        postalCode: txt(dir.postalCode).toUpperCase(),
        lat: num(a.location?.latitude),
        lng: num(a.location?.longitude),
        hours: a.hours && typeof a.hours === "object" ? a.hours : null,
        nearBy:
          typeof a.nearByPostalCode === "string"
            ? a.nearByPostalCode.split(",").map((s) => s.trim()).filter((s) => /^\d{4}$/.test(s))
            : [],
      };
    });
  // Si el filtro dejó todo afuera (Correo cambió el formato de algún campo), es un
  // error y no "la provincia no tiene sucursales".
  if (lista.length === 0) throw new Error("agencies_sin_sucursales_validas");
  return lista;
}

/**
 * Cotiza un envío. Devuelve las tarifas de Correo Argentino (domicilio y/o
 * sucursal) para el paquete dado. Lanza Error si la API falla o rechaza — el
 * caller decide el fallback.
 */
export async function cotizarCorreo(args: {
  cpOrigen: string;
  cpDestino: string;
  pesoGramos: number;
  altoCm: number;
  anchoCm: number;
  profundidadCm: number;
}): Promise<RateCorreo[]> {
  if (!correoConfigurado()) throw new Error("correo_no_configurado");
  const token = await obtenerToken();

  const body = {
    customerId: CUSTOMER_ID,
    postalCodeOrigin: String(args.cpOrigen),
    postalCodeDestination: String(args.cpDestino),
    // deliveredType omitido a propósito → la API devuelve D y S en una llamada.
    dimensions: {
      weight: Math.max(1, Math.min(25000, Math.round(args.pesoGramos))),
      height: Math.max(1, Math.min(150, Math.round(args.altoCm))),
      width: Math.max(1, Math.min(150, Math.round(args.anchoCm))),
      length: Math.max(1, Math.min(150, Math.round(args.profundidadCm))),
    },
  };

  const r = await fetchCorreo(`${BASE}/rates`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(body),
    // Con tope: si no contesta, el cotizador cae al estimado en vez de colgarse.
    signal: AbortSignal.timeout(8_000),
  });
  const data = (await r.json().catch(() => ({}))) as {
    rates?: Array<Record<string, unknown>>;
    code?: number | string;
    message?: string;
  };

  if (!r.ok) {
    const msg = String(data?.message || `rates_http_${r.status}`).trim();
    throw new Error(msg || `rates_http_${r.status}`);
  }

  const rates = Array.isArray(data?.rates) ? data.rates : [];
  return rates.map((rt) => ({
    deliveredType: rt.deliveredType === "S" ? ("S" as const) : ("D" as const),
    productType: String(rt.productType || ""),
    productName: String(rt.productName || "Correo Argentino"),
    price: Number(rt.price) || 0,
    deliveryTimeMin: parseInt(String(rt.deliveryTimeMin ?? ""), 10) || 0,
    deliveryTimeMax: parseInt(String(rt.deliveryTimeMax ?? ""), 10) || 0,
  }));
}
