/**
 * La ruta del vendedor es su sucursal de origen (así la arma UsuariosSyncTask).
 * El catálogo de usuarios (sp_MovilesUsuarios) puede traer sucursal_origen en
 * null; en ese caso se usa la sucursal_origen de la sesión de login, que
 * AuthService siempre llena (con `sucursal` si no viene).
 */
export function rutaDesdeSucursalOrigen(usuario: any): string | null {
  const origen = usuario?.sucursal_origen ?? usuario?.sucursalOrigen;
  if (origen === null || origen === undefined || origen === "") return null;
  const valor = String(origen).trim();
  return valor && valor !== "0" ? valor : null;
}

const tieneRuta = (ruta: unknown): boolean => {
  if (ruta === null || ruta === undefined) return false;
  const valor = String(ruta).trim();
  return Boolean(valor) && valor !== "0";
};

const mismaClave = (a: unknown, b: unknown): boolean =>
  a !== null && a !== undefined && b !== null && b !== undefined &&
  String(a).trim().toUpperCase() === String(b).trim().toUpperCase();

/**
 * Rellena Usuario.ruta donde falte: primero con su propia sucursalOrigen y,
 * para el usuario de la sesión, con la sucursal_origen del login. Debe
 * llamarse dentro de un realm.write(). Regresa cuántos usuarios se repararon.
 */
export function repararRutasUsuarios(
  realm: { objects: (name: string) => any },
  sesion?: any,
): number {
  const rutaSesion = rutaDesdeSucursalOrigen(sesion);
  let reparados = 0;
  for (const usuario of Array.from(realm.objects("Usuario")) as any[]) {
    if (tieneRuta(usuario.ruta)) continue;
    const ruta =
      rutaDesdeSucursalOrigen(usuario) ??
      (rutaSesion && mismaClave(usuario.claveEmpleado, sesion?.claveEmpleado) ? rutaSesion : null);
    if (!ruta) continue;
    usuario.ruta = ruta;
    reparados++;
  }
  return reparados;
}
