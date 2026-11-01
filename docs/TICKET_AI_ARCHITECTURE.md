# Motor de interpretación de tickets

**Estado:** `lib/ticket-ai/` **no está conectado a la app**. Hay un proveedor simulado
y uno real (OpenAI), este último solo usado desde el laboratorio (`lab/openai-run.ts`).

```
PDF → checkReceiptPdf → hash → TicketAIProvider.extract()
    → origen fijado por el servidor → reconcileReceipt() → TicketInterpretation
```

`interpretTicket` no escribe en ningún sitio: devuelve un resultado. Crear el ticket
es un paso posterior, y seguirá pasando por el importador actual, en `pending_review`.

## Piezas

| Archivo | Responsabilidad |
|---|---|
| `types.ts` | `TicketAIProvider`, `TicketAIError` |
| `interpret.ts` | El recorrido completo y `TicketAIRun` (hash, proveedor, modelo, tokens, tiempo, resultado) |
| `config.ts` | Elegir proveedor y modelo por configuración |
| `mock-provider.ts` | Proveedor simulado |
| `ticket-schema.ts` | Esquema estricto e instrucciones, comunes a cualquier proveedor |
| `budget.ts` | Control preventivo de gasto del laboratorio |
| `compare.ts` | Comparación con un JSON de referencia; solo mide |
| `providers/openai.ts` | Adaptador de OpenAI: Responses API, PDF y Structured Outputs, sin SDK |
| `providers/openai-pricing.ts` | Precios y coste estimado |
| `providers/index.ts` | Elige proveedor según el entorno |

## Resultados

| `outcome` | Significado |
|---|---|
| `ready_for_review` | Pasa la validación. `reconciliation.status` puede ser `needs_review` |
| `invalid_document` | No es un PDF válido; no llega al proveedor |
| `provider_failed` | Error del proveedor o tiempo agotado |
| `invalid_output` | La salida no es válida o no cuadra |

## Reglas

- **La salida de la IA no es de fiar:** pasa siempre por `reconcileReceipt`.
- **El origen lo fija el servidor:** se sobrescribe `source`, incluido el hash, para
  que el proveedor no pueda saltarse la detección de duplicados.
- **La Casa nunca sale de la IA:** un `home_id` en la salida invalida el ticket.
- **El proveedor no tiene acceso a nada más:** recibe el PDF y devuelve datos.
- **Errores:** el usuario ve un mensaje genérico, nunca el texto del proveedor, que
  podría contener datos internos.
- **Configuración:** `TICKET_AI_PROVIDER` y `TICKET_AI_MODEL`, solo de servidor; sin
  ellas, el motor queda desactivado. Una variable `NEXT_PUBLIC_TICKET_AI*` se rechaza.

## Añadir un proveedor

Implementar `TicketAIProvider`, traducir sus errores a `TicketAIError`, respetar
`signal` y registrarlo como fábrica en `createTicketAIProvider`. Nada más cambia.

## Pendiente

- `createTicketAIProviderFromEnv` recibe el entorno como parámetro: falta el punto de
  servidor que le pase `process.env`.
- Guardar `TicketAIRun` y su coste (requiere migración).
- Evitar procesar dos veces el mismo PDF (hoy solo se calcula el hash).
