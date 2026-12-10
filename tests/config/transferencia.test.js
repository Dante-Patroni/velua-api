const {
  leerConfigTransferencia,
  avisarSiEstaDeshabilitada,
} = require("../../src/config/transferencia");

/** Configuración válida, con lo que se cambie en cada test. */
const entorno = (cambios = {}) => ({
  TRANSFERENCIA_ALIAS: "velua.prueba.mp",
  TRANSFERENCIA_CBU: "0000000000000000000000",
  TRANSFERENCIA_TITULAR: "Tienda de Prueba",
  DESCUENTO_TRANSFERENCIA: "10",
  ...cambios,
});

describe("leerConfigTransferencia", () => {
  it("con datos válidos habilita la transferencia", () => {
    expect(leerConfigTransferencia(entorno())).toEqual({
      habilitada: true,
      motivo: null,
      datos: {
        alias: "velua.prueba.mp",
        cbu: "0000000000000000000000",
        titular: "Tienda de Prueba",
      },
      descuento: 10,
    });
  });

  it("sin ningún dato bancario la deshabilita, sin romper nada", () => {
    expect(leerConfigTransferencia({})).toMatchObject({
      habilitada: false,
      datos: null,
      descuento: 0,
    });
  });

  it.each([
    ["alias corto", { TRANSFERENCIA_ALIAS: "corto" }, "TRANSFERENCIA_ALIAS"],
    ["alias con espacio", { TRANSFERENCIA_ALIAS: "velua prueba" }, "TRANSFERENCIA_ALIAS"],
    ["CBU de 21 dígitos", { TRANSFERENCIA_CBU: "000000000000000000000" }, "TRANSFERENCIA_CBU"],
    ["CBU con letras", { TRANSFERENCIA_CBU: "00000000000000000000AB" }, "TRANSFERENCIA_CBU"],
    ["titular vacío", { TRANSFERENCIA_TITULAR: "   " }, "TRANSFERENCIA_TITULAR"],
    ["falta un dato", { TRANSFERENCIA_CBU: undefined }, "TRANSFERENCIA_CBU"],
  ])("%s la deshabilita y nombra la variable", (_caso, cambios, variable) => {
    const config = leerConfigTransferencia(entorno(cambios));

    expect(config.habilitada).toBe(false);
    expect(config.motivo).toContain(variable);
  });

  it("el motivo nunca incluye el valor configurado", () => {
    const config = leerConfigTransferencia(
      entorno({ TRANSFERENCIA_CBU: "1234567890123456789012345" })
    );

    expect(config.motivo).not.toContain("1234567890");
  });

  it.each(["", "0", "20"])("acepta el descuento %j", (valor) => {
    expect(leerConfigTransferencia(entorno({ DESCUENTO_TRANSFERENCIA: valor })).habilitada).toBe(
      true
    );
  });

  it.each(["21", "100", "-5", "10.5", "abc", "1e1"])("rechaza el descuento %j", (valor) => {
    const config = leerConfigTransferencia(entorno({ DESCUENTO_TRANSFERENCIA: valor }));

    expect(config).toMatchObject({ habilitada: false, descuento: 0 });
    expect(config.motivo).toContain("DESCUENTO_TRANSFERENCIA");
  });

  it("la configuración no se puede modificar después de leerla", () => {
    const config = leerConfigTransferencia(entorno());

    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(config.datos)).toBe(true);
  });
});

describe("avisarSiEstaDeshabilitada", () => {
  const logger = () => ({ warn: jest.fn() });

  it("deshabilitada, deja el motivo en el log", () => {
    const log = logger();
    const config = leerConfigTransferencia(entorno({ DESCUENTO_TRANSFERENCIA: "35" }));

    avisarSiEstaDeshabilitada(config, log);

    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn.mock.calls[0][0]).toContain("[transferencia] deshabilitada");
    expect(log.warn.mock.calls[0][0]).toContain("DESCUENTO_TRANSFERENCIA");
  });

  it("sin datos bancarios también lo avisa", () => {
    const log = logger();

    avisarSiEstaDeshabilitada(leerConfigTransferencia({}), log);

    expect(log.warn).toHaveBeenCalledWith("[transferencia] deshabilitada: Sin datos bancarios");
  });

  it("el log nunca incluye el valor configurado", () => {
    const log = logger();
    const config = leerConfigTransferencia(entorno({ TRANSFERENCIA_CBU: "1234567890" }));

    avisarSiEstaDeshabilitada(config, log);

    expect(log.warn.mock.calls[0][0]).toContain("TRANSFERENCIA_CBU");
    expect(log.warn.mock.calls[0][0]).not.toContain("1234567890");
  });

  it("habilitada, no escribe nada", () => {
    const log = logger();

    avisarSiEstaDeshabilitada(leerConfigTransferencia(entorno()), log);

    expect(log.warn).not.toHaveBeenCalled();
  });
});

describe("leerPlazosTransferencia", () => {
  const { leerPlazosTransferencia, PLAZOS } = require("../../src/config/transferencia");

  it("sin cargar, usa 2 h de reserva y 24 h de aviso", () => {
    expect(leerPlazosTransferencia({})).toEqual({
      valido: true,
      motivo: null,
      reservaHoras: 2,
      avisoHoras: 24,
    });
  });

  it("vacío o con espacios es lo mismo que sin cargar", () => {
    const plazos = leerPlazosTransferencia({
      TRANSFERENCIA_RESERVA_HORAS: "  ",
      TRANSFERENCIA_AVISO_HORAS: "",
    });
    expect(plazos).toMatchObject({ valido: true, reservaHoras: 2, avisoHoras: 24 });
  });

  it.each([
    ["1", "1", 1, 1],
    ["24", "72", 24, 72],
    ["4", "48", 4, 48],
  ])("acepta reserva %s y aviso %s", (reserva, aviso, reservaHoras, avisoHoras) => {
    expect(
      leerPlazosTransferencia({
        TRANSFERENCIA_RESERVA_HORAS: reserva,
        TRANSFERENCIA_AVISO_HORAS: aviso,
      })
    ).toEqual({ valido: true, motivo: null, reservaHoras, avisoHoras });
  });

  it.each([
    ["0", "TRANSFERENCIA_RESERVA_HORAS"],
    ["25", "TRANSFERENCIA_RESERVA_HORAS"],
    ["2.5", "TRANSFERENCIA_RESERVA_HORAS"],
    ["2h", "TRANSFERENCIA_RESERVA_HORAS"],
    ["-1", "TRANSFERENCIA_RESERVA_HORAS"],
    ["999", "TRANSFERENCIA_RESERVA_HORAS"],
  ])("una reserva de %s no es válida y nombra %s", (valor, variable) => {
    const plazos = leerPlazosTransferencia({ TRANSFERENCIA_RESERVA_HORAS: valor });
    expect(plazos.valido).toBe(false);
    expect(plazos.motivo).toBe(
      `${variable} tiene que ser un entero de 1 a ${PLAZOS.reserva.maximo}`
    );
    // Los plazos quedan en el valor por defecto: los pedidos existentes siguen con una regla conocida.
    expect(plazos).toMatchObject({ reservaHoras: 2, avisoHoras: 24 });
  });

  it.each(["0", "73", "100", "24.0"])("un aviso de %s no es válido", (valor) => {
    const plazos = leerPlazosTransferencia({ TRANSFERENCIA_AVISO_HORAS: valor });
    expect(plazos.valido).toBe(false);
    expect(plazos.motivo).toBe("TRANSFERENCIA_AVISO_HORAS tiene que ser un entero de 1 a 72");
  });

  it("un plazo inválido apaga la transferencia, con el motivo sin el valor", () => {
    const config = leerConfigTransferencia(entorno({ TRANSFERENCIA_RESERVA_HORAS: "48" }));
    expect(config).toMatchObject({ habilitada: false, datos: null });
    expect(config.motivo).toContain("TRANSFERENCIA_RESERVA_HORAS");
    expect(config.motivo).not.toContain("48");
  });

  it("los plazos no se pueden modificar después de leerlos", () => {
    expect(Object.isFrozen(leerPlazosTransferencia({}))).toBe(true);
  });
});

describe("leerCupoTransferencia", () => {
  const { leerCupoTransferencia, CUPO } = require("../../src/config/transferencia");

  it("sin cargar, el cupo es 3", () => {
    expect(leerCupoTransferencia({})).toEqual({ valido: true, motivo: null, maximo: 3 });
  });

  it.each([
    ["1", 1],
    ["10", 10],
    ["50", 50],
  ])("acepta %s", (valor, maximo) => {
    expect(leerCupoTransferencia({ TRANSFERENCIA_PENDIENTES_MAX: valor })).toEqual({
      valido: true,
      motivo: null,
      maximo,
    });
  });

  it.each(["0", "51", "-3", "3.5", "tres", "999"])("%s no es válido y queda en 3", (valor) => {
    expect(leerCupoTransferencia({ TRANSFERENCIA_PENDIENTES_MAX: valor })).toEqual({
      valido: false,
      motivo: `TRANSFERENCIA_PENDIENTES_MAX tiene que ser un entero de 1 a ${CUPO.maximo}`,
      maximo: 3,
    });
  });

  it("un cupo inválido apaga la transferencia: no se abre sin tope", () => {
    const config = leerConfigTransferencia(entorno({ TRANSFERENCIA_PENDIENTES_MAX: "0" }));
    expect(config).toMatchObject({ habilitada: false, datos: null });
    expect(config.motivo).toContain("TRANSFERENCIA_PENDIENTES_MAX");
  });
});
