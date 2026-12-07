/**
 * Sucursales de Correo Argentino para "Retiro en sucursal" (SOLO SERVER-SIDE).
 *
 * El cliente elige en el checkout la sucursal donde va a retirar; queda guardada
 * en el pedido para que la dueña no tenga que preguntarle (y, en una fase 2, para
 * cargar el envío solo en MiCorreo con /shipping/import → `shipping.agency`).
 *
 * - La lista sale de GET /agencies (@/lib/correo-argentino), una provincia por
 *   llamada, y se cachea en memoria 12 h por instancia (Buenos Aires pesa ~1 MB;
 *   no va al Data Cache de Next para no gastar escrituras de ISR del plan free).
 * - Orden: por distancia al CP del cliente. La ubicación del CP sale de las mismas
 *   sucursales (promedio de las coordenadas de las que tienen ese CP); si el CP no
 *   tiene sucursal propia, se usa el CP conocido numéricamente más cercano.
 */

import { obtenerAgenciasCorreo, type AgenciaCorreo } from "@/lib/correo-argentino";
import type { SucursalCorreo } from "@/lib/provincias";

const TTL_MS = 12 * 60 * 60 * 1000;

type DatosProvincia = {
  lista: SucursalCorreo[];
  /** Texto normalizado de cada sucursal (mismo índice que `lista`), para buscar. */
  textos: string[];
  /** CP4 → [lat, lng] promedio de sus sucursales. */
  coordCp: Map<string, [number, number]>;
  /** CP4 conocidos (con coordenadas), ordenados numéricamente. */
  cpsOrdenados: number[];
};

const cache = new Map<string, { ts: number; datos: DatosProvincia }>();
const enVuelo = new Map<string, Promise<DatosProvincia>>();

/** Sin acentos, minúsculas, un espacio. */
export function normalizar(s: string): string {
  return String(s || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

const MINUSCULAS = new Set(["de", "del", "y", "e"]);
/** "AV BENAVIDEZ" → "Av Benavidez" (la API manda todo en mayúsculas). */
function titulo(s: string): string {
  return String(s || "")
    .toLowerCase()
    .split(" ")
    .filter(Boolean)
    .map((w, i) => (i > 0 && MINUSCULAS.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");
}

const DIAS: Array<[string, string]> = [
  ["monday", "Lun"],
  ["tuesday", "Mar"],
  ["wednesday", "Mié"],
  ["thursday", "Jue"],
  ["friday", "Vie"],
  ["saturday", "Sáb"],
  ["sunday", "Dom"],
];
/** "0800" → "8", "0830" → "8:30". */
function hora(h: string | undefined): string {
  const m = String(h || "").match(/^(\d{1,2}):?(\d{2})$/);
  if (!m) return "";
  return m[2] === "00" ? String(Number(m[1])) : `${Number(m[1])}:${m[2]}`;
}
/** Horarios de la API → "Lun a Vie 10 a 17 · Sáb 9 a 13". */
export function resumirHorario(hours: AgenciaCorreo["hours"]): string {
  if (!hours) return "";
  const grupos: Array<{ desde: string; hasta: string; rango: string }> = [];
  for (const [clave, corto] of DIAS) {
    const h = hours[clave];
    const ini = hora(h?.start);
    const fin = hora(h?.end);
    if (!ini || !fin) continue;
    const rango = `${ini} a ${fin}`;
    const ult = grupos[grupos.length - 1];
    const anterior = DIAS[DIAS.findIndex(([c]) => c === clave) - 1]?.[1];
    if (ult && ult.rango === rango && ult.hasta === anterior) ult.hasta = corto;
    else grupos.push({ desde: corto, hasta: corto, rango });
  }
  return grupos
    .map((g) => `${g.desde === g.hasta ? g.desde : `${g.desde} a ${g.hasta}`} ${g.rango}`)
    .join(" · ");
}

function aSucursal(a: AgenciaCorreo, provincia: string): SucursalCorreo {
  const cp4 = (a.postalCode.match(/^[A-Z]?(\d{4})/) || [])[1] || "";
  return {
    codigo: a.code,
    nombre: titulo(a.name),
    direccion: titulo([a.streetName, a.streetNumber].filter(Boolean).join(" ")),
    localidad: titulo(a.locality),
    partido: titulo(a.city),
    provincia: a.provinceCode || provincia,
    cp: a.postalCode,
    cp4,
    horario: resumirHorario(a.hours),
    lat: a.lat,
    lng: a.lng,
  };
}

async function cargarProvincia(provincia: string): Promise<DatosProvincia> {
  const agencias = await obtenerAgenciasCorreo(provincia);
  const pares = agencias.map((a) => ({ s: aSucursal(a, provincia), cercanos: a.nearBy }));
  // Unas pocas sucursales vienen sin CP (41 de 3.754 en dic-2026). Sin CP el envío
  // se cotizaría al CP del cliente y no al de la sucursal: se toma el primero de
  // sus "cercanos" o, si no tiene, el de la sucursal con CP más cercana.
  const conCp = pares.filter((p) => p.s.cp4 && p.s.lat != null && p.s.lng != null);
  for (const p of pares) {
    if (p.s.cp4) continue;
    if (p.cercanos[0]) {
      p.s.cp4 = p.cercanos[0];
      continue;
    }
    const { lat, lng } = p.s;
    if (lat == null || lng == null || !conCp.length) continue;
    let mejor = conCp[0];
    for (const q of conCp) {
      if (km([lat, lng], [q.s.lat as number, q.s.lng as number]) < km([lat, lng], [mejor.s.lat as number, mejor.s.lng as number])) mejor = q;
    }
    p.s.cp4 = mejor.s.cp4;
  }
  const lista = pares
    .map((p) => p.s)
    // Las de código más bajo suelen ser las sucursales propias de Correo (B0044);
    // las de código alto, comercios adheridos. Sirve de desempate en el orden.
    .sort((x, y) => x.codigo.localeCompare(y.codigo));
  const textos = lista.map((s) => normalizar(`${s.nombre} ${s.direccion} ${s.localidad} ${s.partido} ${s.cp4}`));

  // Ubicación de cada CP: primero con las sucursales que TIENEN ese CP; los CP que
  // solo aparecen como "cercanos" de alguna sucursal toman la ubicación de esa.
  const propias = new Map<string, Array<[number, number]>>();
  const cercanas = new Map<string, Array<[number, number]>>();
  for (const { s, cercanos } of pares) {
    if (s.lat == null || s.lng == null) continue;
    const punto: [number, number] = [s.lat, s.lng];
    if (s.cp4) propias.set(s.cp4, [...(propias.get(s.cp4) || []), punto]);
    for (const c of cercanos) cercanas.set(c, [...(cercanas.get(c) || []), punto]);
  }
  const coordCp = new Map<string, [number, number]>();
  const promedio = (ps: Array<[number, number]>): [number, number] => [
    ps.reduce((t, p) => t + p[0], 0) / ps.length,
    ps.reduce((t, p) => t + p[1], 0) / ps.length,
  ];
  for (const [cp, ps] of cercanas) coordCp.set(cp, promedio(ps));
  for (const [cp, ps] of propias) coordCp.set(cp, promedio(ps)); // las propias mandan
  const cpsOrdenados = [...coordCp.keys()].map(Number).sort((a, b) => a - b);
  return { lista, textos, coordCp, cpsOrdenados };
}

/** Hora de la última falla por provincia: no se reintenta antes de 30 s. */
const ultimaFalla = new Map<string, number>();
const ESPERA_TRAS_FALLA_MS = 30 * 1000;

function fallaReciente(provincia: string): boolean {
  const t = ultimaFalla.get(provincia);
  return t !== undefined && Date.now() - t < ESPERA_TRAS_FALLA_MS;
}

/** Pide la lista a Correo (una sola llamada en vuelo por provincia). */
function refrescar(provincia: string): Promise<DatosProvincia> {
  let p = enVuelo.get(provincia);
  if (!p) {
    p = cargarProvincia(provincia)
      .then((datos) => {
        cache.set(provincia, { ts: Date.now(), datos });
        ultimaFalla.delete(provincia);
        return datos;
      })
      .catch((err) => {
        ultimaFalla.set(provincia, Date.now());
        throw err;
      })
      .finally(() => enVuelo.delete(provincia));
    enVuelo.set(provincia, p);
  }
  return p;
}

/**
 * Lista de una provincia, cacheada. Con la copia vencida se devuelve la vieja AL
 * TOQUE y se refresca en segundo plano: si Correo está lento o caído, el cliente
 * no espera. Sin copia y con una falla hace menos de 30 s, falla enseguida (no
 * hace esperar el timeout en cada tecla del buscador).
 */
async function datosProvincia(provincia: string): Promise<DatosProvincia> {
  const c = cache.get(provincia);
  if (c) {
    if (Date.now() - c.ts >= TTL_MS && !fallaReciente(provincia)) refrescar(provincia).catch(() => {});
    return c.datos;
  }
  if (fallaReciente(provincia)) throw new Error("agencies_fallo_reciente");
  return refrescar(provincia);
}

/** Ubicación aproximada de un CP dentro de la provincia, o null. */
function ubicarCp(d: DatosProvincia, cp4: string): [number, number] | null {
  if (!/^\d{4}$/.test(cp4)) return null;
  const exacta = d.coordCp.get(cp4);
  if (exacta) return exacta;
  const n = Number(cp4);
  let mejor: number | null = null;
  for (const x of d.cpsOrdenados) {
    if (mejor === null || Math.abs(x - n) < Math.abs(mejor - n)) mejor = x;
    if (x > n) break;
  }
  return mejor !== null ? d.coordCp.get(String(mejor)) || null : null;
}

/** Distancia en km (haversine). */
function km(a: [number, number], b: [number, number]): number {
  const rad = Math.PI / 180;
  const dLat = (b[0] - a[0]) * rad;
  const dLng = (b[1] - a[1]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLng / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

/**
 * Sucursales de la provincia ordenadas por cercanía al CP del cliente. Con `q`,
 * solo las que tienen todas las palabras en el nombre, la calle, la localidad, el
 * partido o el CP.
 */
export async function buscarSucursales(args: {
  provincia: string;
  cp?: string;
  q?: string;
  limite?: number;
}): Promise<SucursalCorreo[]> {
  const d = await datosProvincia(args.provincia);
  const palabras = normalizar(args.q || "").split(" ").filter(Boolean);
  let idx = d.lista.map((_, i) => i);
  if (palabras.length) idx = idx.filter((i) => palabras.every((w) => d.textos[i].includes(w)));
  const origen = ubicarCp(d, String(args.cp || "").replace(/\D/g, "").slice(0, 4));
  if (origen) {
    const dist = new Map<number, number>();
    for (const i of idx) {
      const s = d.lista[i];
      dist.set(i, s.lat != null && s.lng != null ? km(origen, [s.lat, s.lng]) : Infinity);
    }
    idx.sort((a, b) => (dist.get(a) as number) - (dist.get(b) as number) || a - b);
  }
  return idx.slice(0, Math.max(1, Math.min(50, args.limite || 20))).map((i) => d.lista[i]);
}

/**
 * La sucursal con ese código en la provincia, o null si no existe (o ya no recibe
 * retiros). Cada instancia del servidor tiene su propia copia: si el código no está
 * y la copia tiene más de 5 minutos, se pide la lista de nuevo UNA vez antes de
 * decir que no existe (el cliente la pudo ver en una copia más nueva). Si ese
 * refresco falla, lanza → el pedido se guarda "sin verificar" en vez de rechazarse.
 */
export async function sucursalPorCodigo(provincia: string, codigo: string): Promise<SucursalCorreo | null> {
  const d = await datosProvincia(provincia);
  const s = d.lista.find((x) => x.codigo === codigo);
  if (s) return s;
  const c = cache.get(provincia);
  if (c && Date.now() - c.ts < 5 * 60 * 1000) return null;
  if (fallaReciente(provincia)) throw new Error("agencies_fallo_reciente");
  const nueva = await refrescar(provincia);
  return nueva.lista.find((x) => x.codigo === codigo) || null;
}
