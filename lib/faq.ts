// Contenido de «Preguntas frecuentes» (/ayuda). Para añadir una pregunta basta
// con añadir una entrada aquí: la página la pinta sola, agrupada por categoría
// en el orden de FAQ_CATEGORIES. El `id` sirve de ancla (/ayuda#id): no lo
// cambies una vez publicado.

export type FaqBlock =
  | { type: "parrafo"; texto: string }
  | { type: "pasos"; pasos: string[] }
  | { type: "nota"; titulo: string; texto: string };

export interface FaqEntry {
  id: string;
  categoria: FaqCategory;
  pregunta: string;
  respuesta: FaqBlock[];
}

export const FAQ_CATEGORIES = ["Tickets y compras"] as const;
export type FaqCategory = (typeof FAQ_CATEGORIES)[number];

export const FAQ: FaqEntry[] = [
  {
    id: "cobro-por-cuenta-de-otro-establecimiento",
    categoria: "Tickets y compras",
    pregunta: "¿Qué hago si un ticket incluye un cobro por cuenta de otro establecimiento?",
    respuesta: [
      {
        type: "parrafo",
        texto:
          "Algunas tiendas funcionan dentro de otra: por ejemplo, la pescadería La Sirena dentro de un AMETLLER. La tienda de dentro te da su propio ticket con el detalle de lo que compraste, pero lo pagas en la caja de la tienda principal, y ese segundo ticket incluye una línea como «Cobro por cuenta de La Sirena» con el mismo importe. Si registras los dos tickets sin más, esa compra se cuenta dos veces.",
      },
      {
        type: "pasos",
        pasos: [
          "Registra el ticket de la tienda de dentro (La Sirena) como cualquier otro: es el que tiene el detalle de los productos.",
          "En «Historial», abre el ticket de la caja principal (AMETLLER) y pulsa «Editar».",
          "En la línea del cobro por cuenta de la otra tienda, pon el importe a 0 y marca «No es de despensa».",
          "En «Total (€)», resta ese importe al total del ticket. Por ejemplo, si el ticket suma 122,56 € y el cobro por cuenta de La Sirena es de 30,00 €, escribe 92,56 €.",
          "Pulsa «Guardar compra».",
        ],
      },
      {
        type: "nota",
        titulo: "¿Por qué no basta con poner la línea a 0?",
        texto:
          "El gasto se calcula con el «Total (€)» de cada ticket, no sumando sus líneas. Por eso hay que corregir también el total. La línea no se puede borrar porque, en un ticket confirmado, las líneas se corrigen pero no se quitan: el ticket es la prueba de la compra.",
      },
      {
        type: "nota",
        titulo: "¿Y si no tengo el ticket de la tienda de dentro?",
        texto:
          "Entonces no cambies nada: deja el ticket de la caja principal tal cual. El gasto será correcto, solo que esa compra aparecerá como una única línea, sin el detalle de los productos.",
      },
    ],
  },
];
