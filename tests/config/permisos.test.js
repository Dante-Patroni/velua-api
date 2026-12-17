const { PERMISOS, PERMISOS_POR_ROL, permisosDeRol } = require("../../src/config/permisos");

describe("permisos", () => {
  test("cada permiso vale lo mismo que su nombre", () => {
    for (const [clave, valor] of Object.entries(PERMISOS)) {
      expect(valor).toBe(clave);
    }
  });

  test("el admin tiene todos los permisos, también cancelar", () => {
    expect([...permisosDeRol("admin")].sort()).toEqual(Object.values(PERMISOS).sort());
    expect(permisosDeRol("admin")).toContain(PERMISOS.PEDIDOS_CANCELAR);
  });

  test("el operador prepara y despacha, pero no cancela", () => {
    const operador = permisosDeRol("operador");

    expect(operador).toContain(PERMISOS.PEDIDOS_GESTIONAR);
    expect(operador).not.toContain(PERMISOS.PEDIDOS_CANCELAR);
  });

  test("el operador no toca dinero, usuarios, borrados ni ventas", () => {
    const operador = permisosDeRol("operador");

    for (const permiso of [
      PERMISOS.PAGOS_CONFIRMAR,
      PERMISOS.PAGOS_DEVOLVER,
      PERMISOS.USUARIOS_GESTIONAR,
      PERMISOS.CATALOGO_BORRAR,
      PERMISOS.VENTAS_REGISTRAR,
    ]) {
      expect(operador).not.toContain(permiso);
    }
  });

  test("PR B: en el catálogo, el operador solo repone stock y desactiva", () => {
    const operador = permisosDeRol("operador");

    expect(operador).not.toContain(PERMISOS.CATALOGO_EDITAR);
    expect(operador).toContain(PERMISOS.CATALOGO_STOCK);
    expect(operador).toContain(PERMISOS.CATALOGO_DESACTIVAR);
    expect(operador.filter((p) => p.startsWith("CATALOGO_")).sort()).toEqual([
      "CATALOGO_DESACTIVAR",
      "CATALOGO_STOCK",
      "CATALOGO_VER",
    ]);
  });

  test("un rol que no existe no tiene permisos", () => {
    expect(permisosDeRol("cliente")).toEqual([]);
    expect(permisosDeRol(undefined)).toEqual([]);
  });

  test("los nombres heredados del prototipo no son roles", () => {
    for (const rol of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
      expect(permisosDeRol(rol)).toEqual([]);
    }
  });

  test("nadie puede sumarle un permiso a un rol en tiempo de ejecución", () => {
    expect(() => permisosDeRol("operador").push(PERMISOS.PEDIDOS_CANCELAR)).toThrow(TypeError);
    expect(() => PERMISOS_POR_ROL.admin.pop()).toThrow(TypeError);
    expect(permisosDeRol("operador")).not.toContain(PERMISOS.PEDIDOS_CANCELAR);
  });
});
