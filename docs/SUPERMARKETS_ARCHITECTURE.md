# Catálogo de supermercados (diseño, pendiente de implementar)

## Problema

Hoy el supermercado es texto libre. Lo que el usuario escribe al revisar un ticket
(o lo que trae el JSON importado) se convierte en un supermercado más, sin revisión,
y queda copiado en cuatro sitios que deben coincidir entre sí:

| Columna | Uso |
|---|---|
| `receipts.store_name` (+ `store_key` generada) | historial, gasto, despensa |
| `product_aliases.retailer` | casar la línea del ticket con su producto (despensa, aviso de «sin validar») |
| `retailer_products.retailer` | catálogo por supermercado, clave de deduplicado |
| `interpreter_proposals.retailer` | cola del intérprete |

Un nombre equivocado no se puede corregir desde la app sin romper la despensa
(ticket y alias dejan de coincidir) ni evitar que vuelva a aparecer.

## Decisiones del usuario (2026-12-02)

- Dan de alta, renombran y fusionan supermercados: **admin y delegate**.
- Un ticket con un supermercado no aprobado queda **pendiente** hasta que se apruebe:
  no alimenta la despensa.

## Modelo

**`supermarkets`**: catálogo global (no es dato de una Casa).
`id`, `name` (único, MAYÚSCULAS vía `normalize_supermarket_name`), `created_by`,
`created_at`, `updated_at`.

**`supermarket_aliases`**: variantes con las que aparece un supermercado en tickets o
JSON («BON PREU SAU», «MERCADONA S.A.»). `supermarket_id`, `alias`,
`normalized_alias` (generada con `normalize_product_text`, única).

**`supermarket_requests`**: solicitudes de alta. `requested_name`, `normalized_name`,
`status` (`pending`/`approved`/`rejected`), `requested_by`, `home_id`,
`resolved_supermarket_id`, `reviewed_by`, `reviewed_at`, `rejection_reason`.

**Clave del diseño: las cuatro columnas de texto pasan a ser claves foráneas a
`supermarkets(name)` con `ON UPDATE CASCADE`.** Así:

- Ya no puede existir un supermercado fuera del catálogo (lo garantiza la BD, no la UI).
- Renombrar es actualizar una fila: Postgres propaga el cambio a tickets, alias,
  productos de tienda y propuestas en la misma transacción.
- Las ~20 funciones SQL que comparan `retailer`/`store_name` siguen funcionando sin
  reescribirse: el valor sigue siendo el mismo texto en MAYÚSCULAS.

Alternativa descartada: `supermarket_id` en todas las tablas. Más «pura», pero obliga
a reescribir esas funciones y los índices únicos de `product_aliases` y
`retailer_products` sin ganar nada que la FK con cascada no dé ya.

RLS: `supermarkets` y `supermarket_aliases` legibles por cualquier autenticado, sin
políticas de escritura. Toda escritura por RPC `SECURITY DEFINER` que comprueba
admin/delegate y registra en `admin_audit_log` (mismo patrón que el intérprete).
`supermarket_requests`: cada usuario ve las suyas; admin/delegate, todas.

## Fases

### Fase 1: catálogo (migración, sin cambios visibles)

1. Crear las tres tablas, RLS y RPC.
2. Sembrar `supermarkets` con los nombres distintos ya existentes en las cuatro
   columnas (normalizados). Los duplicados o erratas actuales entran tal cual y se
   limpian después con «Fusionar».
3. Añadir las cuatro FK con `ON UPDATE CASCADE`.
4. `resolve_supermarket(text)`: nombre oficial a partir de un nombre o una variante,
   o `null` si no se conoce.
5. `list_supermarkets()` pasa a leer del catálogo.

### Fase 2: tickets

- **Revisar ticket**: el supermercado se elige de una lista (sin texto libre). Opción
  «Mi supermercado no está»: el usuario escribe el nombre y se crea una solicitud.
- **Estado nuevo `pending_supermarket`** («Pendiente de supermercado») y
  `receipts.supermarket_request_id`. Como la despensa, el aviso de «sin validar» y el
  gasto solo cuentan tickets `reviewed`, el ticket queda fuera de todo hasta que se
  apruebe. Sus líneas tampoco se envían al intérprete todavía.
- **Importar JSON**: el nombre del fichero pasa por `resolve_supermarket`; si no se
  conoce, se crea la solicitud y el ticket queda pendiente al confirmarlo.
- **Cambiar el supermercado de un ticket concreto** a otro del catálogo: corrige
  tickets mal etiquetados.

### Fase 3: administración (`/admin/supermercados`, admin y delegate)

- Lista con el número de tickets, alias y propuestas de cada supermercado.
- **Solicitudes**:
  - *Crear*: alta nueva con ese nombre.
  - *Es uno que ya existe*: el nombre pasa a ser variante de ese supermercado.
  - *Rechazar*: el ticket vuelve a `pending_review` para que el usuario elija otro.

  Al aprobar, los tickets de esa solicitud pasan a `reviewed` y sus líneas se envían
  al intérprete, dentro de la misma RPC.
- **Renombrar**: una fila; la cascada hace el resto.
- **Variantes**: añadir y quitar.
- **Fusionar A en B**: transaccional, como `merge_canonical_products`:
  - Tickets y propuestas de A pasan a B.
  - Alias: si la misma línea existe en los dos, se conserva el de B y se suman sus
    contadores.
  - Productos de tienda: si chocan con la clave de deduplicado, se reapuntan los
    alias al de B y se borra el de A.
  - El nombre de A queda como variante de B, para que no vuelva a aparecer.
  - Propuestas pendientes de A y B con el mismo texto e interpretación distinta
    pueden quedar en conflicto: es correcto, el moderador las resuelve como siempre.

### Fase 4: limpieza

Actualizar `CLAUDE.md`, `lib/supermarkets.ts` (la normalización de texto sigue, pero
la fuente de verdad pasa a ser el catálogo) y los tipos de `lib/types/database.ts`.

## Pendiente de decidir durante la implementación

- Las propuestas que se envían al aprobar una solicitud quedan con
  `submitted_by` = moderador (las envía la RPC). Alternativa: guardar el usuario
  original en la solicitud y usarlo.
