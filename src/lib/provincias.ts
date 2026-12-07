/**
 * Provincias argentinas con el código de 1 letra que usa Correo Argentino
 * (MiCorreo: `provinceCode` en /agencies y /shipping/import, y la primera letra
 * del CPA, p. ej. B1621IQN). Sin imports de servidor: lo usa el checkout.
 */

export type Provincia = { codigo: string; nombre: string };

/** Orden alfabético, para el selector del checkout. */
export const PROVINCIAS: Provincia[] = [
  { codigo: "B", nombre: "Buenos Aires" },
  { codigo: "K", nombre: "Catamarca" },
  { codigo: "H", nombre: "Chaco" },
  { codigo: "U", nombre: "Chubut" },
  { codigo: "C", nombre: "Ciudad de Buenos Aires" },
  { codigo: "X", nombre: "Córdoba" },
  { codigo: "W", nombre: "Corrientes" },
  { codigo: "E", nombre: "Entre Ríos" },
  { codigo: "P", nombre: "Formosa" },
  { codigo: "Y", nombre: "Jujuy" },
  { codigo: "L", nombre: "La Pampa" },
  { codigo: "F", nombre: "La Rioja" },
  { codigo: "M", nombre: "Mendoza" },
  { codigo: "N", nombre: "Misiones" },
  { codigo: "Q", nombre: "Neuquén" },
  { codigo: "R", nombre: "Río Negro" },
  { codigo: "A", nombre: "Salta" },
  { codigo: "J", nombre: "San Juan" },
  { codigo: "D", nombre: "San Luis" },
  { codigo: "Z", nombre: "Santa Cruz" },
  { codigo: "S", nombre: "Santa Fe" },
  { codigo: "G", nombre: "Santiago del Estero" },
  { codigo: "V", nombre: "Tierra del Fuego" },
  { codigo: "T", nombre: "Tucumán" },
];

export function esProvincia(codigo: string): boolean {
  return PROVINCIAS.some((p) => p.codigo === codigo);
}

export function nombreProvincia(codigo: string): string {
  return PROVINCIAS.find((p) => p.codigo === codigo)?.nombre || "";
}

/**
 * Sucursal de Correo Argentino tal como la ve el checkout y como se guarda en el
 * pedido (`sucursal_json` en la hoja PedidosWeb). `codigo` es el que pide
 * /shipping/import en `shipping.agency` (p. ej. B0044).
 */
export type SucursalCorreo = {
  codigo: string;
  nombre: string;
  /** Calle y número. */
  direccion: string;
  localidad: string;
  /** Partido / departamento (p. ej. Tigre). */
  partido: string;
  /** Código de provincia de 1 letra. */
  provincia: string;
  /** CPA completo (B1621IQN); puede venir vacío. */
  cp: string;
  /** Los 4 dígitos del CP; puede venir vacío. */
  cp4: string;
  /** Resumen de horarios: "Lun a Vie 10 a 17 · Sáb 9 a 13". */
  horario: string;
  lat: number | null;
  lng: number | null;
};

/** Texto de una línea para mails, WhatsApp y la app. */
export function textoSucursal(s: Pick<SucursalCorreo, "codigo" | "nombre" | "direccion" | "localidad" | "partido" | "cp4">): string {
  const lugar = [s.direccion, s.localidad].filter(Boolean).join(", ");
  const partido = s.partido && s.partido.toLowerCase() !== s.localidad.toLowerCase() ? ` (${s.partido})` : "";
  return `${s.nombre} (${s.codigo})${lugar ? ` — ${lugar}${partido}` : ""}${s.cp4 ? `, CP ${s.cp4}` : ""}`;
}
