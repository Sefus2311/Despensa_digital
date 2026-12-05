import { type NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/middleware";

export async function middleware(request: NextRequest) {
  return updateSession(request);
}

export const config = {
  matcher: [
    /*
     * Aplica a todas las rutas excepto assets estáticos. El manifest de la PWA
     * también es público: el navegador lo pide sin las cookies de la sesión y,
     * si se redirigiera a /login, el móvil no reconocería la app.
     */
    "/((?!_next/static|_next/image|.*\\.(?:svg|png|jpg|jpeg|webp|ico|webmanifest)$).*)",
  ],
};
