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

## Reglas

- No guardes tickets reales ni datos personales fuera de `lab/tickets/`: un ticket
  puede incluir dirección, tarjeta o datos de fidelización.
- Un JSON de referencia se escribe mirando el PDF, nunca copiando el resultado de
  la validación: si no, la prueba no demuestra nada.
- No corrijas importes para que cuadre el total. Si no cuadra, anótalo en
  `incidencias.md`.

El contrato y sus reglas están en `docs/RECEIPT_CONTRACT.md`.
