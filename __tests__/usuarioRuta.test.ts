import { repararRutasUsuarios, rutaDesdeSucursalOrigen } from "../services/usuarioRuta";

const fakeRealm = (usuarios: any[]) => ({
  objects: (name: string) => (name === "Usuario" ? usuarios : []),
});

describe("usuarioRuta", () => {
  it("toma la ruta de sucursalOrigen (camelCase o snake_case)", () => {
    expect(rutaDesdeSucursalOrigen({ sucursalOrigen: 38 })).toBe("38");
    expect(rutaDesdeSucursalOrigen({ sucursal_origen: "12" })).toBe("12");
    expect(rutaDesdeSucursalOrigen({ sucursalOrigen: 0 })).toBeNull();
    expect(rutaDesdeSucursalOrigen({})).toBeNull();
  });

  it("repara usuarios sin ruta y respeta los que ya tienen una", () => {
    const sinRuta = { claveEmpleado: "CBERP14", ruta: null, sucursalOrigen: 38 };
    const rutaCero = { claveEmpleado: "B", ruta: "0", sucursalOrigen: 5 };
    const conRuta = { claveEmpleado: "C", ruta: "7", sucursalOrigen: 9 };
    const sinOrigen = { claveEmpleado: "D", ruta: null, sucursalOrigen: null };

    const reparados = repararRutasUsuarios(fakeRealm([sinRuta, rutaCero, conRuta, sinOrigen]));

    expect(reparados).toBe(2);
    expect(sinRuta.ruta).toBe("38");
    expect(rutaCero.ruta).toBe("5");
    expect(conRuta.ruta).toBe("7");
    expect(sinOrigen.ruta).toBeNull();
  });

  it("si el catálogo trae sucursalOrigen en null, usa la sucursal_origen de la sesión solo para ese usuario", () => {
    const logueado = { claveEmpleado: "CBERP14", ruta: null, sucursalOrigen: null };
    const otro = { claveEmpleado: "OTRO", ruta: null, sucursalOrigen: null };
    const sesion = { claveEmpleado: "cberp14", sucursal_origen: 38, idSucursal: 38 };

    const reparados = repararRutasUsuarios(fakeRealm([logueado, otro]), sesion);

    expect(reparados).toBe(1);
    expect(logueado.ruta).toBe("38");
    expect(otro.ruta).toBeNull();
  });
});
