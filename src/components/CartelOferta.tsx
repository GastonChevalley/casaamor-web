import { textoDescuento, type CartelOfertaConfig } from "@/lib/cartel-oferta";

/**
 * Cartel de texto sobre la foto de un producto en oferta (arriba a la izquierda).
 * Va dentro de un contenedor `relative`. Si `texto` está vacío no renderiza nada.
 * Colores por defecto = marca (bordó + crema); la app puede cambiarlos.
 */
export function CartelOferta({
  texto,
  cfg,
  grande = false,
}: {
  texto: string;
  cfg?: CartelOfertaConfig | null;
  grande?: boolean;
}) {
  if (!texto) return null;
  const style: React.CSSProperties = {};
  if (cfg?.fondo) style.backgroundColor = cfg.fondo;
  if (cfg?.color) style.color = cfg.color;
  const tam = grande
    ? "top-4 left-4 max-w-[70%] px-3 py-1.5 text-xs sm:text-sm tracking-wide"
    : // En celular (tarjetas de ~150px) letras un poco más juntas: "ÚLTIMOS DE NAVIDAD" entra en 1 renglón a 360px.
      "top-3 left-3 max-w-[calc(100%-1.5rem)] px-1.5 sm:px-2 py-1 text-[10px] sm:text-[11px] tracking-normal sm:tracking-wide line-clamp-2";
  return (
    <span
      data-cartel-oferta=""
      className={`absolute z-10 ${tam} text-balance break-words -rotate-2 origin-left rounded-md bg-burgundy text-cream-light font-bold uppercase leading-tight shadow-md ring-1 ring-gold/70`}
      style={style}
    >
      {texto}
    </span>
  );
}

/** Píldora "20% OFF" para ir al lado del precio. */
export function PildoraDescuento({ pct, grande = false }: { pct: number; grande?: boolean }) {
  return (
    <span
      data-pildora-descuento=""
      className={`inline-block self-center whitespace-nowrap rounded bg-gold text-burgundy font-bold leading-none ${
        grande ? "px-2 py-1 text-sm" : "px-1.5 py-[3px] text-[10px] sm:text-[11px]"
      }`}
    >
      {textoDescuento(pct)}
    </span>
  );
}
