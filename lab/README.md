# Laboratorio de tickets

Comprueba tickets contra el contrato y la conciliación económica
(`lib/receipt-import/reconcile.ts`). Trabaja solo con ficheros locales: no usa
Supabase, ni credenciales, ni red, y no crea compras.

```
lab/
  synthetic/          casos inventados, versionados, sin datos personales
  tickets/            tickets reales: EXCLUIDO de Git
    ticket-01/
      original.pdf    copia del ticket
      reference.json  JSON comprobado a mano contra el PDF
      result.json     lo genera la prueba
      incidencias.md  limitaciones encontradas
```

## Ejecutar

```bash
npx vitest run lib/receipt-import/lab.test.ts
```

Una prueba falla si la conciliación encuentra errores. Los avisos quedan en
`result.json`, y el estado `needs_review` no hace fallar la prueba.

## Prueba real con OpenAI

Requiere en `.env.local`: `OPENAI_API_KEY`, `TICKET_AI_PROVIDER=openai` y
`TICKET_AI_MODEL=gpt-6-luna`. No forma parte de `npm run test`.

```bash
# Verificación, sin consumir tokens
npx vitest run --config lab/vitest.openai.config.ts
# Interpretar los tickets autorizados
LAB_OPENAI_RUN=1 npx vitest run --config lab/vitest.openai.config.ts
```

Solo procesa `ticket-01` y `ticket-02`, una vez cada uno salvo que se indique
`LAB_OPENAI_RETRY=ticket-01`, con un máximo de dos. Cada llamada reserva su coste
máximo antes de hacerse, y se bloquea si superaría el presupuesto de 3 USD. Es una
estimación local, no una garantía de facturación. El consumo queda en
`lab/tickets/openai-ledger.json` y cada resultado en `openai-run-N.json`, excluidos de Git.

## Colección principal de tickets

La colección de referencia vive fuera del repositorio: una carpeta por ticket con su
PDF y su JSON aprobado. La ruta se indica en `.env.local` como `LAB_COLLECTION_DIR`.

**Los originales son intocables.** El código solo crea archivos nuevos con prefijo
`MD_LAB_`, y si un nombre existe genera otra versión. Por cada interpretación:
`MD_LAB_RESULTADO_<fecha>.json` y `MD_LAB_COMPARACION_<fecha>.json`. Cada ticket se
identifica por los primeros 12 caracteres del hash de su PDF.

```bash
# Inventario, sin escribir nada
npx vitest run --config lab/vitest.collection.config.ts
# Guardar el informe global (MD_LAB_INFORME_GLOBAL_<fecha>.md)
LAB_WRITE_REPORT=1 npx vitest run --config lab/vitest.collection.config.ts
# Ver el plan de una selección: ids, carpetas o all
LAB_TICKETS="<id>,<carpeta>" npx vitest run --config lab/vitest.collection.config.ts
# Interpretar: requiere además autorización expresa
LAB_TICKETS="<id>" LAB_OPENAI_RUN=1 npx vitest run --config lab/vitest.collection.config.ts
```

**Autorización de envío:** solo se envían a OpenAI los identificadores que consten en
`lab/tickets/collection-authorized.json` (`{"ids": ["..."]}`), que solo debe crearse
con la indicación expresa del propietario. Sin ese archivo no se envía nada.

**Intentos:** máximo 2 por combinación de ticket, modelo y versión de instrucciones.
El gasto se acumula en el mismo registro y con el mismo límite de 3 USD.

**Comparación:** `compareNormalized` mide por separado cabecera, economía, cantidades,
texto, interpretación comercial e incompatibilidades del contrato. Las referencias
siguen la convención 1.0 (peso en `inventory_quantity`, descuentos integrados en la
línea): se traducen al comparar, sin modificarlas. Un nombre comercial distinto o un
descuento integrado no cuentan como error de lectura.

## Reglas

- No guardes tickets reales ni datos personales fuera de `lab/tickets/`: un ticket
  puede incluir dirección, tarjeta o datos de fidelización.
- Un JSON de referencia se escribe mirando el PDF, nunca copiando el resultado de
  la validación: si no, la prueba no demuestra nada.
- No corrijas importes para que cuadre el total. Si no cuadra, anótalo en
  `incidencias.md`.

El contrato y sus reglas están en `docs/RECEIPT_CONTRACT.md`.
