// Genera src/lib/cp-provincia.ts: la tabla CP (4 dígitos) → provincia con la que el
// checkout adivina la provincia del cliente para mostrarle las sucursales de Correo.
//
// Sale de la API oficial (GET /agencies de las 24 provincias): la letra del CPA de
// cada sucursal (B1621IQN → B) es su provincia real, y `nearByPostalCode` suma los
// CP vecinos. Los CP consecutivos de la misma provincia se juntan en rangos.
//
// Uso (desde web/):  node scripts/generar-cp-provincia.mjs
// Lee MCN_API_USER / MCN_API_PASSWORD / MCN_CUSTOMER_ID de .env.local, en memoria:
// no las imprime ni las guarda. Solo lectura contra la API. Correrlo de vez en
// cuando (los CP casi no cambian); la provincia es solo una sugerencia que el
// cliente puede cambiar.
import fs from "fs";

const env = Object.fromEntries(
  fs
    .readFileSync(new URL("../.env.local", import.meta.url), "utf8")
    .split(/\r?\n/)
    .filter((l) => /^MCN_/.test(l))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")];
    }),
);
const BASE = (env.MCN_API_BASE || "https://api.correoargentino.com.ar/micorreo/v1").replace(/\/+$/, "");
const basic = Buffer.from(`${env.MCN_API_USER}:${env.MCN_API_PASSWORD}`).toString("base64");
const rt = await fetch(`${BASE}/token`, { method: "POST", headers: { Authorization: `Basic ${basic}` } });
if (!rt.ok) throw new Error(`token: HTTP ${rt.status}`);
const { token } = await rt.json();

const conteo = new Map(); // cp4 → { provincia: peso }
const sumar = (cp, p, peso) => {
  if (!/^\d{4}$/.test(cp)) return;
  const m = conteo.get(cp) || {};
  m[p] = (m[p] || 0) + peso;
  conteo.set(cp, m);
};
for (const prov of "ABCDEFGHJKLMNPQRSTUVWXYZ") {
  const q = new URLSearchParams({ customerId: env.MCN_CUSTOMER_ID, provinceCode: prov, services: "pickup_availability" });
  const r = await fetch(`${BASE}/agencies?${q}`, { headers: { Authorization: `Bearer ${token}` } });
  const lista = await r.json();
  if (!Array.isArray(lista)) throw new Error(`${prov}: HTTP ${r.status}`);
  for (const a of lista) {
    const m = String(a?.location?.address?.postalCode || "").match(/^([A-Z])(\d{4})/);
    if (m) sumar(m[2], m[1], 3);
    const cercanos = typeof a?.nearByPostalCode === "string" ? a.nearByPostalCode.split(",") : [];
    for (const c of cercanos) sumar(c.trim(), m ? m[1] : prov, 1);
  }
  console.log(prov, lista.length, "sucursales");
}

const mejor = (cp) => Object.entries(conteo.get(cp)).sort((a, b) => b[1] - a[1])[0][0];
const rangos = [];
for (const cp of [...conteo.keys()].sort()) {
  const p = mejor(cp);
  const n = Number(cp);
  const ult = rangos[rangos.length - 1];
  if (ult && ult[2] === p) ult[1] = n;
  else rangos.push([n, n, p]);
}

const hoy = new Date().toISOString().slice(0, 10);
const filas = [];
for (let i = 0; i < rangos.length; i += 6) {
  filas.push("  " + rangos.slice(i, i + 6).map(([a, b, p]) => `[${a}, ${b}, "${p}"]`).join(", ") + ",");
}
const ts = `/**
 * CP (4 dígitos) → provincia (código de 1 letra de Correo Argentino).
 *
 * ⚠️ ARCHIVO GENERADO por scripts/generar-cp-provincia.mjs el ${hoy} a partir de
 * las sucursales de la API MiCorreo (${conteo.size} CP conocidos, ${rangos.length} rangos).
 * No editar a mano: volver a correr el script.
 *
 * Es solo una SUGERENCIA para preseleccionar la provincia en el checkout; el
 * cliente la puede cambiar. Un CP que cae entre dos rangos de la misma provincia
 * se asigna a esa provincia; entre provincias distintas, no se adivina (null).
 */

/** [desde, hasta, provincia], ordenados y sin solaparse. */
const RANGOS: ReadonlyArray<readonly [number, number, string]> = [
${filas.join("\n")}
];

export function provinciaDesdeCp(cp: string): string | null {
  const n = Number(String(cp || "").replace(/\\D/g, "").slice(0, 4));
  if (!(n >= 1000 && n <= 9999)) return null;
  // Último rango que empieza en n o antes (búsqueda binaria).
  let lo = 0;
  let hi = RANGOS.length - 1;
  let i = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (RANGOS[mid][0] <= n) {
      i = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  if (i >= 0 && n <= RANGOS[i][1]) return RANGOS[i][2];
  const antes = i >= 0 ? RANGOS[i][2] : null;
  const despues = i + 1 < RANGOS.length ? RANGOS[i + 1][2] : null;
  return antes && antes === despues ? antes : null;
}
`;
fs.writeFileSync(new URL("../src/lib/cp-provincia.ts", import.meta.url), ts);
console.log(`OK: ${conteo.size} CP, ${rangos.length} rangos → src/lib/cp-provincia.ts`);
