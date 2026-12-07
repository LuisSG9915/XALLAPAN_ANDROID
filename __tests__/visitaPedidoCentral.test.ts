import { retirarVisitasDePedidosRetirados } from "../services/visitaPedidoCentral";

// Realm simulado: solo lo que usa el helper (objects().filtered() y delete()).
const crearRealm = (pedidos: any[], visitas: any[]) => {
  const tablas: Record<string, any[]> = { Pedido: [...pedidos], Visita: [...visitas] };
  const filtrar = (tabla: string, query: string, args: any[]) =>
    tablas[tabla].filter((obj) => {
      if (tabla === "Pedido") return obj.folio === args[0];
      return obj.tipo === args[0] && obj.idOriginal === args[1] && obj.visitado === 0;
    });
  return {
    tablas,
    objects: (tabla: string) => ({
      filtered: (query: string, ...args: any[]) => filtrar(tabla, query, args),
    }),
    delete: (objs: any[]) => {
      for (const tabla of Object.keys(tablas)) {
        tablas[tabla] = tablas[tabla].filter((obj) => !objs.includes(obj));
      }
    },
  };
};

describe("retirarVisitasDePedidosRetirados", () => {
  it("borra la visita tipo 99 del folio que ya no tiene pedido", () => {
    const realm = crearRealm(
      [],
      [
        { id: "pedido-279-2026-11-26", idOriginal: 279, tipo: 99, visitado: 0 },
        { id: "2323399-2026-11-26", idOriginal: 279, tipo: 1, visitado: 0 }, // visita real, no se toca
      ],
    );

    expect(retirarVisitasDePedidosRetirados(realm, [279])).toBe(1);
    expect(realm.tablas.Visita.map((v) => v.id)).toEqual(["2323399-2026-11-26"]);
  });

  it("no borra si aun quedan renglones del folio", () => {
    const realm = crearRealm(
      [{ folio: 279, idProducto: 5 }],
      [{ id: "pedido-279", idOriginal: 279, tipo: 99, visitado: 0 }],
    );

    expect(retirarVisitasDePedidosRetirados(realm, [279])).toBe(0);
    expect(realm.tablas.Visita).toHaveLength(1);
  });

  it("conserva la visita ya atendida", () => {
    const realm = crearRealm([], [{ id: "pedido-279", idOriginal: 279, tipo: 99, visitado: 1 }]);

    expect(retirarVisitasDePedidosRetirados(realm, [279])).toBe(0);
    expect(realm.tablas.Visita).toHaveLength(1);
  });

  it("revisa cada folio una sola vez e ignora folios invalidos", () => {
    const realm = crearRealm(
      [],
      [
        { id: "pedido-279", idOriginal: 279, tipo: 99, visitado: 0 },
        { id: "pedido-280", idOriginal: 280, tipo: 99, visitado: 0 },
      ],
    );

    expect(retirarVisitasDePedidosRetirados(realm, [279, 279, 0, NaN, 280])).toBe(2);
    expect(realm.tablas.Visita).toHaveLength(0);
  });
});
