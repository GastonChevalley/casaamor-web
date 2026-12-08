/**
 * Cartel de oferta: texto libre sobre la foto de un producto EN OFERTA
 * (ej "ÚLTIMOS DE NAVIDAD"), configurable desde la app.
 *
 * Reglas (las define la app; la planilla guarda solo el dato):
 *   - Solo se muestra si el producto está en oferta (oferta && descOfertaPct > 0).
 *   - Texto propio del producto (columna `cartel_oferta`) > texto general
 *     (ConfigWeb `cartel_oferta_texto`). Si los dos están vacíos, no hay cartel.
 *   - `sinCartel` (el producto lo desactivó) gana siempre: sin cartel aunque haya general.
 *   - Colores: ConfigWeb `cartel_oferta_color_fondo` / `_color_texto`. Si faltan o no
 *     son un #RRGGBB válido → los colores de la marca (bordó + crema) por clase CSS.
 */
import type { ConfigWeb } from "./api";

export const CARTEL_MAX = 40;

export type CartelOfertaConfig = {
  texto: string;
  fondo: string; // "#rrggbb" o "" (= color de la marca)
  color: string; // "#rrggbb" o "" (= color de la marca)
};

const HEX = /^#[0-9a-f]{6}$/i;

function limpiarTexto(v: unknown): string {
  const s = String(v ?? "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  // Cortar por caracteres completos (un emoji ocupa 2 unidades: cortarlo al medio deja "�").
  return Array.from(s).slice(0, CARTEL_MAX).join("").trim();
}

function color(v: unknown): string {
  const s = String(v ?? "").trim();
  return HEX.test(s) ? s : "";
}

export function cartelOfertaDesdeConfig(config: ConfigWeb | null | undefined): CartelOfertaConfig {
  const c = config || {};
  const texto = limpiarTexto(c.cartel_oferta_texto);
  const fondo = color(c.cartel_oferta_color_fondo);
  const letra = color(c.cartel_oferta_color_texto);
  // Colores propios solo de a pares: uno propio + uno de la marca puede quedar ilegible.
  const ambos = !!(fondo && letra);
  return {
    texto: texto === "-" ? "" : texto, // "-" = sin cartel (igual que en el producto)
    fondo: ambos ? fondo : "",
    color: ambos ? letra : "",
  };
}

/**
 * "20% OFF" con el mismo % que usa el precio: 12,5 se muestra "12,5% OFF", no "13%"
 * (no anunciar más descuento del que hay). Hasta 1 decimal, con coma.
 */
export function textoDescuento(pct: unknown): string {
  const n = Math.round((Number(pct) || 0) * 10) / 10;
  return String(n).replace(".", ",") + "% OFF";
}

/** Texto a mostrar ("" = sin cartel). No mira la oferta: eso lo decide quien llama. */
export function textoCartelOferta(
  item: { cartelOferta?: string; sinCartel?: boolean },
  cfg: CartelOfertaConfig | null | undefined,
): string {
  if (item.sinCartel) return "";
  const propio = limpiarTexto(item.cartelOferta);
  if (propio === "-") return "";
  return propio || (cfg ? cfg.texto : "");
}
