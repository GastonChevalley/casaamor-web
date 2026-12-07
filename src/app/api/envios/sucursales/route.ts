/**
 * GET /api/envios/sucursales?cp=1621&provincia=B&q=benavidez
 *
 * Sucursales de Correo Argentino donde el cliente puede retirar su pedido, para
 * la opción "Retiro en sucursal" del checkout. Ordenadas por cercanía al CP.
 *  - `provincia` (código de 1 letra) es opcional: sin ella se adivina por el CP
 *    (@/lib/cp-provincia). Si no se puede adivinar, responde `provincia: null` y el
 *    checkout le pide al cliente que la elija.
 *  - `q` filtra por nombre, calle, localidad, partido o CP.
 *
 * Response: { ok:true, provincia, provinciaAdivinada, sucursales:[SucursalCorreo] }
 *         | { ok:false, error:'no_disponible'|'api_correo'|… }
 * Datos públicos de Correo (sin contactos de los encargados). Ver @/lib/sucursales-correo.
 */

import { NextRequest, NextResponse } from "next/server";
import { checkRateLimit, getClientIp, rateLimitHeaders } from "@/lib/ratelimit";
import { correoConfigurado } from "@/lib/correo-argentino";
import { provinciaDesdeCp } from "@/lib/cp-provincia";
import { esProvincia } from "@/lib/provincias";
import { buscarSucursales } from "@/lib/sucursales-correo";

export const runtime = "nodejs";

// Se dispara al escribir en el buscador (con debounce): margen para un humano.
const LIMIT = 60;
const WINDOW_MS = 60 * 1000;

export async function GET(req: NextRequest) {
  const ip = getClientIp(req);
  const rl = checkRateLimit(`envios-sucursales:${ip}`, LIMIT, WINDOW_MS);
  const headers = { ...rateLimitHeaders(LIMIT, rl), "Cache-Control": "no-store" };
  if (!rl.ok) {
    return NextResponse.json({ ok: false, error: "rate_limit_exceeded" }, { status: 429, headers });
  }

  const sp = req.nextUrl.searchParams;
  const cp = String(sp.get("cp") || "").replace(/\D/g, "").slice(0, 4);
  const q = String(sp.get("q") || "").trim().slice(0, 60);
  const provPedida = String(sp.get("provincia") || "").trim().toUpperCase();
  if (provPedida && !esProvincia(provPedida)) {
    return NextResponse.json({ ok: false, error: "provincia_invalida" }, { status: 400, headers });
  }
  if (cp && !/^\d{4}$/.test(cp)) {
    return NextResponse.json({ ok: false, error: "cp_invalido" }, { status: 400, headers });
  }

  const provincia = provPedida || (cp ? provinciaDesdeCp(cp) : null);
  if (!provincia) {
    return NextResponse.json(
      { ok: true, provincia: null, provinciaAdivinada: false, sucursales: [] },
      { headers },
    );
  }
  if (!correoConfigurado()) {
    return NextResponse.json({ ok: false, error: "no_disponible" }, { status: 503, headers });
  }

  try {
    const sucursales = await buscarSucursales({ provincia, cp, q, limite: 20 });
    return NextResponse.json(
      { ok: true, provincia, provinciaAdivinada: !provPedida, sucursales },
      { headers },
    );
  } catch (err) {
    console.error("[envios/sucursales] API Correo falló:", (err as Error)?.message || err);
    return NextResponse.json({ ok: false, error: "api_correo" }, { status: 502, headers });
  }
}
