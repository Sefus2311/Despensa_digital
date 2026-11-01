# Contrato de tickets `receipt_interpretation_v1` (1.x)

Formato interno, independiente de cualquier proveedor de IA. Todo lo que llegue
por esta vía pasa por la misma validación, sin acceso directo a las tablas.

**Estado:** el importador real (`validate.ts` → `adapter.ts` → `persist.ts` → RPC
`import_receipt_json`) sigue con las reglas 1.0. Los campos 1.1 y la conciliación
(`reconcile.ts`) todavía **no están conectados a la app**; solo los usa el
laboratorio (`lab/README.md`).

## Tres niveles de validación

| Nivel | Pregunta | Dónde |
|---|---|---|
| Estructural | ¿Están los campos, con el tipo y formato correctos? | `validate.ts` |
| Económico | ¿Cuadran los importes? | `reconcile.ts` |
| Semántico | ¿Coincide con el PDF? ¿Es ese el producto? | Pendiente |

`validation.totals_match` nunca se lee: el resultado siempre se calcula.

## Campos

Los campos 1.0 no cambian de nombre, tipo ni significado.

| Dato | Campo | Tratamiento |
|---|---|---|
| Supermercado | `receipt.supermarket` | Obligatorio; se guarda en MAYÚSCULAS |
| Fecha | `receipt.purchase_date` | Obligatoria, fecha real; futura = aviso |
| Fecha ausente (solo laboratorio) | `receipt.purchase_date: null` | El ticket no la muestra: `needs_review` y se pide al usuario. El importador real sigue rechazándola |
| Texto sin precio (1.1) | `lines[].product_text` | Descripción impresa, sin cantidad ni importes. Pensado como clave estable; aún no se usa ni se guarda |
| Nº de ticket | `receipt.receipt_number` | Opcional; se usa para detectar duplicados |
| Producto | `product_name` | Obligatorio; interpretado |
| Texto original | `raw_text` | Obligatorio; literal, sin retocar |
| Cantidad y unidad | `purchase_quantity`, `unit` | `ud.`, `gr.`, `ml.`; `kg` y `l` solo en laboratorio |
| Precio unitario | `unit_price` | Opcional |
| Base del precio (1.1) | `price_basis` | `ud.`, `kg` o `l`: a qué se refiere `unit_price` |
| Importe de línea | `total_price` | **Siempre neto pagado**, ≥ 0 |
| Importe bruto (1.1) | `gross_price` | Opcional, antes de descuento |
| Descuento de línea (1.1) | `line_discount`, `discount_text` | Opcional, en positivo |
| Descuentos generales (1.1) | `general_discounts[]` | `raw_text`, `type`, `amount` > 0 |
| Devoluciones (1.1) | `returns[]` | `raw_text`, `quantity` > 0, `unit`, `amount` > 0; opcionales `product_name` y `original_receipt_number` |
| Anulaciones en caja (1.1) | `voided_lines[]` | `raw_text`, `original_raw_text`, `quantity`, `charged_amount`, `voided_amount`, `remaining_line_number`. Nunca suman |
| Ajuste de redondeo (1.1) | `receipt.rounding_adjustment` | Con signo; solo si está impreso |
| Subtotal e impuestos | `receipt.subtotal`, `tax_total`, `taxes[]` | Opcionales |
| Lista antigua | `discounts[]` | Informativa, de forma libre: **nunca suma** |

**Tipos de descuento general:** `coupon`, `promotion`, `loyalty` (solo si el ticket
lo resta del total) y `other`. Una tarjeta regalo o un vale son formas de pago, no
descuentos: no reducen el gasto y se rechazan aquí.

## Reglas económicas

Todo se calcula con enteros: céntimos, milésimas de cantidad y diezmilésimas de
euro en el precio unitario.

| Regla | Comprobación | Si falla |
|---|---|---|
| E1 | Los importes tienen como máximo 2 decimales | Error |
| E2 | `cantidad × unit_price` frente al bruto | 1 céntimo: nota de redondeo; más: error |
| E3 | `gross_price − line_discount = total_price`; descuento ≤ bruto | Error |
| E4 | `subtotal + tax_total = total`; base + cuota; cuota según el tipo | 1 céntimo: nota; más: aviso. Nunca error |
| E5 | Fórmula del total, sin tolerancia | Error |
| E6 | Mismo texto como descuento de línea y general | Aviso |
| E7 | `discounts[]` con contenido | Nota: no interviene |
| E8 | `charged_amount − voided_amount` es 0 o el importe de `remaining_line_number`; nunca negativo | Error |

```
suma(total_price) − suma(general_discounts) − suma(returns) + rounding_adjustment = total
```

**Estados:** con algún error, `invalid`; con algún aviso, `needs_review`; si no,
`consistent`. Las notas no cambian el estado.

**E2 se omite con una nota** cuando la unidad y la base no son comparables, por
ejemplo `gr.` sin `price_basis`: no se inventa una conversión.

**E4 no puede ser error:** muchos tickets no desglosan todo. El ejemplo de
`docs/examples/` lista impuestos solo de una parte del total.

## Por qué así

- **Sin negativos en `lines`:** un error de interpretación podría colar una línea
  negativa como compra. Por eso descuentos y devoluciones van en bloques propios.
- **Sin reparto del descuento general:** falsearía el precio de cada producto.
- **Sin tolerancia en el total:** permitiría ocultar errores reales.
- **`rounding_adjustment` siempre pide revisión:** no se puede cuadrar nada sin que se vea.

## Compatibilidad

- Cualquier JSON aceptado por el importador sigue aceptado: `validateReceiptImport`
  sin opciones se comporta igual, y `mode: "lab"` no lo usa ningún flujo de la app.
- Un JSON 1.1 enviado hoy al importador no puede crear una compra errónea: con
  descuento general o devolución, las líneas no suman el total y se rechaza. Con
  descuento solo por línea se importa bien, pero sin guardar el bruto.

## Anulación en caja ≠ devolución ≠ descuento

- **Anulación:** se corrige un producto dentro de la misma compra. Ese producto no se
  compró, así que `lines` lleva solo lo realmente comprado y `voided_lines[]` conserva
  lo impreso como evidencia. La línea restante mantiene su `raw_text` literal.
- **Devolución:** se devuelve algo de una compra anterior. Resta del total.
- **Descuento:** el producto se compró más barato.

Con anulaciones, `lines` ya suma el total, y por eso el importador actual acepta el
ticket sin cambios. `voided_lines` no se guarda todavía.

## Devoluciones: qué falta para admitirlas de verdad

Hoy solo se pueden representar. No generan inventario ni afectan al gasto, porque
`toImportPayload` no las recibe. Admitirlas en el importador exigiría:

1. Permitir `total` negativo y tickets sin `lines` en `validate.ts`.
2. Guardarlas: tabla propia o `import_data`, con migración.
3. Decidir cómo restan del gasto mensual y si tocan la despensa (hoy no hay stock real).

## Pendiente antes de conectar la IA

- `gross_price`, `line_discount`, `general_discounts` y `returns` no se guardan:
  `adapter.ts` y el RPC no los conocen. Requiere migración y autorización.
- `kg` y `l` en el importador real (hoy se aceptan `gr.` y se reetiquetan).
- Conectar `reconcileReceipt` al flujo de importación.
- Probar los descuentos con un ticket real: de momento solo hay casos inventados.
- Productos a granel cuyo ticket no imprime el peso: no se puede saber la cantidad.
