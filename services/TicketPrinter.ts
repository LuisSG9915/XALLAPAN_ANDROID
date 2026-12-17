import { Alert, Platform, Share } from "react-native";
import BluetoothPrinterService from "./BluetoothPrinterService";

export type TicketLine = string;
export type TicketContent = TicketLine[];

export interface TicketOptions {
  title?: string;
  width?: number;
  encoding?: string;
  barcode?: string;
}

export interface KitBreakdownItem {
  description: string;
  quantity: number;
  price: number;
  total: number;
}

export interface SaleTicketItem {
  description: string;
  quantity: number;
  price: number;
  total: number;
  isCombo?: boolean;
  comboBreakdown?: KitBreakdownItem[];
  esInventariable?: boolean;
}

export interface SaleTicketData {
  clientName: string;
  clientDomicilio?: string;
  paymentMethod: string;
  items: Array<SaleTicketItem>;
  total: number;
  date?: Date;
  ticketNumber?: string;
  businessName?: string;
  businessAddress?: string;
  taxId?: string;
  domicilio?: string;
  regimenFiscal?: string;
  phone?: string;
  ticketFinal?: string;
  sellerName?: string;
  branch?: number | string;
  pago0?: boolean;
}

export interface PrecorteTicketData {
  date: Date;
  items: Array<{
    product: string;
    entries: number;
    exits: number;
    inventory: number;
  }>;
  totalCash: number;
  totalSales?: number;
  totalExpenses?: number;
}

export interface CorteTicketData {
  fecha: string;
  ruta: string;
  usuario: string;
  inventarioVendido: Array<{ nombreProducto: string; cantTotal: number }>;
  inventarioABordo: Array<{ descripcion: string; saldo: number }>;
  importesPorProducto: Array<{ nombreProducto: string; importe: number }>;
  tiposPago: Array<{ descripcion: string; total: number }>;
  resumenVisitas?: {
    totalProgramadas: number;
    totalRealizadasAgenda: number;
    porcentajeAgenda: number;
    totalVisitasRealizadas: number;
    visitasNoAgendadas: number;
  };
  envases?: {
    envVendido: number;
    envVendidoEco: number;
    envCambiado: number;
    envPrestado: number;
    envPrestadoEco: number;
    cambiadosPorProducto: Array<{ descripcionCorta: string; claveProd: number; cantidadEntrada: number }>;
    intercambioPorProducto?: Array<{ descripcion: string; claveProd: number; cantidad: number }>;
    prestamoPorProducto?: Array<{ descripcion: string; claveProd: number; cantidad: number }>;
    recuperadosPorProducto?: Array<{ descripcion: string; claveProd: number; cantidad: number }>;
    envasesVendidosPorProducto?: Array<{ descripcion: string; claveProd: number; cantidad: number }>;
  };
}

class TicketPrinter {
  private readonly DEFAULT_WIDTH = 32;

  /**
   * Normaliza las líneas del ticket en un string
   */
  private normalize(lines: TicketContent): string {
    return lines.join("\n");
  }

  /**
   * Crea una línea separadora
   */
  separator(char: string = "=", width: number = this.DEFAULT_WIDTH): string {
    return char.repeat(width);
  }

  /**
   * Centra un texto en el ancho especificado
   */
  center(text: string, width: number = this.DEFAULT_WIDTH): string {
    if (text.length >= width) return text;
    const padding = Math.floor((width - text.length) / 2);
    return " ".repeat(padding) + text + " ".repeat(width - padding - text.length);
  }

  /**
   * Formatea una línea con texto a la izquierda y valor a la derecha
   */
  leftRight(left: string, right: string, width: number = this.DEFAULT_WIDTH): string {
    const totalLen = left.length + right.length;
    if (totalLen >= width) {
      return `${left}${right}`;
    }
    const spaces = width - totalLen;
    return `${left}${" ".repeat(spaces)}${right}`;
  }

  /**
   * Divide un texto en múltiples líneas según el ancho máximo
   */
  wrapText(text: string, maxWidth: number): string[] {
    if (text.length <= maxWidth) return [text];
    const words = text.split(" ");
    const lines: string[] = [];
    let currentLine = "";
    for (const word of words) {
      if (currentLine.length === 0) {
        currentLine = word;
      } else if (currentLine.length + 1 + word.length <= maxWidth) {
        currentLine += " " + word;
      } else {
        lines.push(currentLine);
        currentLine = word;
      }
    }
    if (currentLine.length > 0) {
      lines.push(currentLine);
    }
    return lines;
  }

  /**
   * Genera un ticket de venta genérico
   */
  generateSaleTicket(data: SaleTicketData): TicketContent {
    const lines: TicketContent = [];
    const date = data.date || new Date();
    const width = this.DEFAULT_WIDTH;

    const businessName = data.businessName || "XALLAPAN";

    // Encabezado de empresa
    lines.push(this.separator());
    lines.push(this.center(businessName, width));

    if (data.businessAddress) {
      lines.push(this.center(data.businessAddress, width));
    } else {
      // lines.push(this.center('Productores de hielo y agua', width));
      // lines.push(this.center('purificados del golfo', width));
    }

    if (data.taxId) {
      lines.push(this.center(`RFC: ${data.taxId}`, width));
    }

    if (data.domicilio) {
      const domicilioLines = this.wrapText(data.domicilio, width);
      domicilioLines.forEach((dl) => lines.push(this.center(` ${dl}`, width)));
    }

    if (data.regimenFiscal) {
      lines.push(this.center(`Régimen: ${data.regimenFiscal}`, width));
    }

    if (data.phone) {
      lines.push(this.center(`TEL ${data.phone}`, width));
    }
    lines.push(this.separator("-"));

    // Fecha y datos generales
    lines.push(`Fecha: ${date.toLocaleString("es-MX")}`);

    if (data.sellerName) {
      lines.push(`Vendedor: ${data.sellerName}`);
    }

    if (data.branch !== undefined) {
      lines.push(`Ruta: ${String(data.branch)}`);
    }

    lines.push(`Cliente: ${data.clientName}`);

    if (data.clientDomicilio) {
      const clientDomLines = this.wrapText(data.clientDomicilio, width);
      clientDomLines.forEach((dl) => lines.push(`Domicilio: ${dl}`));
    }

    if (data.ticketNumber) {
      lines.push(`FOLIO: ${data.ticketNumber}`);
    }

    lines.push(this.separator("-"));

    // Detalle de productos
    data.items.forEach((item) => {
      const descLines = this.wrapText(item.description, width);
      descLines.forEach((dl) => lines.push(dl));
      const cantidad = item.quantity.toString().padEnd(4).substring(0, 4);
      const precio = `$${item.price.toFixed(2)}`;
      const importe = `$${item.total.toFixed(2)}`;
      const precioCol = precio.padStart(8);
      const importeCol = importe.padStart(9);
      const lineaNum = `  ${cantidad} x ${precioCol} ${importeCol}`;
      lines.push(lineaNum);

      // Desglose de combo/kit (solo si NO es inventariable)
      if (item.isCombo && !item.esInventariable && item.comboBreakdown && item.comboBreakdown.length > 0) {
        lines.push(this.center("└──--------------------", width));
        item.comboBreakdown.forEach((kitItem, index) => {
          const isLast = index === item.comboBreakdown!.length - 1;
          const connector = isLast ? "└" : "├";
          const kitDesc = kitItem.description.substring(0, width - 15);
          const kitQty = kitItem.quantity.toString().padStart(2);
          const kitPrice = `$${kitItem.price.toFixed(2)}`.padStart(8);
          lines.push(`  ${connector}─ ${kitQty} ${kitDesc}`);
          lines.push(`      ${kitPrice}`);
        });
      }
    });

    lines.push(this.separator("-"));

    // Forma de pago y total - usa descripción directamente de la tabla FormaPago
    const metodoLabel = (data.paymentMethod || "N/A").toString().toUpperCase();
    const totalTicket = data.pago0 ? 0 : data.total;

    lines.push(this.center("FORMA DE PAGO", width));
    lines.push(this.leftRight(metodoLabel, `$${totalTicket.toFixed(2)}`, width));

    lines.push(this.separator());
    const mensajeFinal = data.ticketFinal || "GRACIAS POR SU COMPRA";
    const mensajeLines = this.wrapText(mensajeFinal, width);
    mensajeLines.forEach((ml) => lines.push(this.center(ml, width)));
    lines.push(this.separator());

    return lines;
  }

  /**
   * Genera un ticket de precorte
   */
  generatePrecorteTicket(data: PrecorteTicketData): TicketContent {
    const lines: TicketContent = [];
    const width = this.DEFAULT_WIDTH;

    // Encabezado
    lines.push(this.separator("=", width));
    // Dejar el título sin centrar para evitar cortes raros en algunas impresoras
    lines.push("PRECORTE");
    lines.push(this.separator("=", width));

    // Fecha y hora (zona horaria México)
    const fechaHoraActual = data.date.toLocaleString("es-MX", {
      timeZone: "America/Mexico_City",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    } as any);
    lines.push(`FECHA: ${fechaHoraActual}`);
    lines.push(this.separator("=", width));

    // Encabezado de tabla: descripción y saldo
    lines.push(this.leftRight("DESCRIPCION", "SALDO", width));
    lines.push(this.separator("-", width));

    // Datos de productos: una sola línea por producto (descripcion + saldo)
    if (data.items.length > 0) {
      data.items.forEach((item) => {
        const maxDescLen = width - 10; // dejar espacio para el saldo y separador
        const desc = item.product.toString().substring(0, maxDescLen);
        const saldo = item.inventory.toFixed(1);
        const saldoCol = saldo.padStart(8);
        lines.push(this.leftRight(desc, saldoCol, width));
      });
    } else {
      lines.push("  No hay datos disponibles");
    }

    lines.push(this.separator("=", width));
    lines.push("");

    // Total efectivo
    lines.push(`TOTAL EFECTIVO: $${data.totalCash.toFixed(2)}`);
    lines.push("");
    lines.push(this.separator("=", width));
    lines.push("");

    return lines;
  }

  /**
   * Genera un ticket genérico de cobranza
   */
  generateBillingTicket(
    clientName: string,
    invoices: Array<{ nota: string; importe: number }>,
    paymentMethod: string,
    total: number,
  ): TicketContent {
    const lines: TicketContent = [];

    lines.push(this.separator());
    lines.push(this.center("COMPROBANTE DE PAGO"));
    lines.push(this.separator());
    lines.push(`FECHA: ${new Date().toLocaleString("es-MX")}`);
    lines.push(`CLIENTE: ${clientName}`);
    lines.push(`FORMA DE PAGO: ${paymentMethod}`);
    lines.push(this.separator("-"));

    lines.push("FACTURAS PAGADAS:");
    invoices.forEach((inv) => {
      lines.push(this.leftRight(inv.nota, `$${inv.importe.toFixed(2)}`));
    });

    lines.push(this.separator("-"));
    lines.push(this.leftRight("TOTAL PAGADO:", `$${total.toFixed(2)}`));
    lines.push(this.separator());
    lines.push(this.center("¡GRACIAS POR SU PAGO!"));
    lines.push(this.separator());

    return lines;
  }

  /**
   * Imprime un ticket genérico
   */
  /**
   * Imprime el ticket. Devuelve true solo si la impresora confirmó la impresión.
   */
  async print(lines: TicketContent, options: TicketOptions | string = {}): Promise<boolean> {
    // Compatibilidad con versión anterior (cuando se pasaba solo el título)
    const opts: TicketOptions = typeof options === "string" ? { title: options } : options;
    const title = opts.title || "Ticket";

    const text = this.normalize(lines);

    try {
      // Asegurar conexión: reconecta automáticamente a la impresora guardada
      // si la conexión se cayó (impresora apagada, fuera de rango, etc.)
      const connected = await BluetoothPrinterService.ensureConnected();

      if (connected) {
        const success = await BluetoothPrinterService.printTicket(lines, opts.barcode);
        if (success) {
          return true; // Impresión exitosa
        }
        // Si falla, continuar con método alternativo
      }

      // Método alternativo: compartir o mostrar
      // Alert.alert("Impresora No Configurada", "¿Deseas configurar una impresora Bluetooth o compartir el ticket?", [
      //   {
      //     text: "Compartir",
      //     onPress: async () => {
      //       if (Platform.OS === "ios" || Platform.OS === "android") {
      //         await Share.share({
      //           message: text,
      //           title: title,
      //         });
      //       }
      //     },
      //   },
      //   {
      //     text: "Configurar Impresora",
      //     onPress: () => {
      //       Alert.alert("Configuración", 'Ve al menú principal y selecciona "Configuración de Impresora"');
      //     },
      //   },
      //   { text: "Cancelar", style: "cancel" },
      // ]);
    } catch (e: any) {
      Alert.alert("Error de Impresión", e?.message || "No fue posible imprimir el ticket");
    }
    return false;
  }

  /**
   * Imprime un ticket de venta. Devuelve true si se imprimió.
   */
  async printSaleTicket(data: SaleTicketData): Promise<boolean> {
    const lines = this.generateSaleTicket(data);
    return this.print(lines, { title: "Ticket de Venta", barcode: data.ticketNumber });
  }

  /**
   * Imprime un ticket de precorte
   */
  async printPrecorteTicket(data: PrecorteTicketData): Promise<void> {
    const lines = this.generatePrecorteTicket(data);
    await this.print(lines, { title: "Precorte" });
  }

  /**
   * Genera un ticket de corte de ruta
   */
  generateCorteTicket(data: CorteTicketData): TicketContent {
    const lines: TicketContent = [];
    const width = this.DEFAULT_WIDTH;

    // Encabezado principal
    lines.push(this.separator("=", width));
    lines.push("[B]" + this.center("CORTE DE RUTA", width));
    lines.push(this.separator("=", width));
    lines.push("");

    // Información de ruta y fecha
    lines.push("[B]RUTA:");
    lines.push(data.ruta || "---");
    lines.push("");
    lines.push("[B]FECHA Y HORA:");
    lines.push(data.fecha);
    lines.push("");
    lines.push("[B]USUARIO:");
    lines.push(data.usuario);

    lines.push("");
    lines.push(this.separator("=", width));
    lines.push("");

    // Inventario Vendido
    lines.push("[B]INVENTARIO VENDIDO");
    lines.push(this.separator("-", width));
    lines.push(this.leftRight("Producto", "Cant", width));
    if (data.inventarioVendido.length === 0) {
      lines.push("  Sin ventas");
    } else {
      data.inventarioVendido.forEach((item) => {
        const maxLen = width - 6;
        const desc = item.nombreProducto.substring(0, maxLen);
        const cant = String(item.cantTotal).padStart(4);
        lines.push(this.leftRight(desc, cant, width));
      });
    }
    lines.push("");

    // Envases
    lines.push("[B]ENVASES");
    lines.push(this.separator("-", width));
    lines.push(this.leftRight("Concepto", "Cant", width));
    const env = data.envases;
    const vendidos = env?.envasesVendidosPorProducto ?? [];
    if (vendidos.length > 0) {
      vendidos.forEach((item) => {
        const desc = `Env Vendido ${item.descripcion}`.substring(0, width - 6);
        lines.push(this.leftRight(desc, String(item.cantidad), width));
      });
    } else {
      lines.push(this.leftRight("Env Vendido", "---", width));
    }
    const section = (
      titulo: string,
      items: Array<{ descripcion: string; cantidad: number }> | undefined,
      prefijo = "",
    ) => {
      if (!items || items.length === 0) return;
      lines.push("");
      lines.push(`[B]${titulo}`);
      lines.push(this.separator("-", width));
      lines.push(this.leftRight("Concepto", "Cant", width));
      items.forEach((item) => {
        const desc = `${prefijo}${item.descripcion}`.substring(0, width - 6);
        lines.push(this.leftRight(desc, String(item.cantidad), width));
      });
    };
    section("CAMBIADO", env?.intercambioPorProducto);
    if (env && env.cambiadosPorProducto.length > 0) {
      section(
        "ENVASES",
        env.cambiadosPorProducto.map((i) => ({ descripcion: i.descripcionCorta, cantidad: i.cantidadEntrada })),
      );
    }
    section("PRESTAMO", env?.prestamoPorProducto);
    section("ENV RECUPERADOS", env?.recuperadosPorProducto, "Envase de ");
    lines.push("");

    // Inventario a bordo
    lines.push("[B]INVENTARIO A BORDO");
    lines.push(this.separator("-", width));
    lines.push(this.leftRight("Producto", "Cant", width));
    if (data.inventarioABordo.length === 0) {
      lines.push("  Sin inventario");
    } else {
      data.inventarioABordo.forEach((item) => {
        const maxLen = width - 6;
        const desc = item.descripcion.substring(0, maxLen);
        const saldo = String(item.saldo).padStart(4);
        lines.push(this.leftRight(desc, saldo, width));
      });
    }
    lines.push("");

    // Importes por producto
    lines.push("[B]IMPORTES POR PRODUCTO");
    lines.push(this.separator("-", width));
    lines.push(this.leftRight("Producto", "Importe", width));
    if (data.importesPorProducto.length === 0) {
      lines.push("  Sin datos");
    } else {
      data.importesPorProducto.forEach((item) => {
        const maxLen = width - 10;
        const desc = item.nombreProducto.substring(0, maxLen);
        const imp = `$${item.importe.toFixed(2)}`;
        lines.push(this.leftRight(desc, imp, width));
      });
    }
    lines.push("");

    // Tipos de pago
    lines.push("[B]TIPOS DE PAGO");
    lines.push(this.separator("-", width));
    lines.push(this.leftRight("Tipo", "Importe", width));
    if (data.tiposPago.length === 0) {
      lines.push("  Sin datos");
    } else {
      data.tiposPago.forEach((item) => {
        const desc = item.descripcion.substring(0, width - 10);
        const imp = `$${item.total.toFixed(2)}`;
        lines.push(this.leftRight(desc, imp, width));
      });
    }

    // Resumen de visitas / cumplimiento de agenda
    if (data.resumenVisitas) {
      const r = data.resumenVisitas;
      lines.push("");
      lines.push("[B]VISITAS");
      lines.push(this.separator("-", width));
      lines.push(
        this.leftRight(
          "Agenda",
          `${r.totalRealizadasAgenda} de ${r.totalProgramadas} (${r.porcentajeAgenda.toFixed(1)}%)`,
          width,
        ),
      );
      lines.push(this.leftRight("Total realizadas", `${r.totalVisitasRealizadas}`, width));
    }

    lines.push("");
    lines.push(this.separator("=", width));
    lines.push("");

    return lines;
  }

  /**
   * Imprime un ticket de corte de ruta
   */
  async printCorteTicket(data: CorteTicketData): Promise<void> {
    const lines = this.generateCorteTicket(data);
    await this.print(lines, { title: "Corte de Ruta" });
  }

  /**
   * Imprime un ticket de cobranza
   */
  async printBillingTicket(
    clientName: string,
    invoices: Array<{ nota: string; importe: number }>,
    paymentMethod: string,
    total: number,
  ): Promise<void> {
    const lines = this.generateBillingTicket(clientName, invoices, paymentMethod, total);
    await this.print(lines, { title: "Comprobante de Pago" });
  }
}

export default new TicketPrinter();
