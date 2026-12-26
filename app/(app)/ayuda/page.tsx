import { FAQ, FAQ_CATEGORIES, type FaqBlock } from "@/lib/faq";

// Preguntas frecuentes. El contenido vive en lib/faq.ts; esta página solo lo
// pinta. Cada pregunta es un <details> nativo (desplegable accesible y sin
// JavaScript) con su `id` como ancla.

function Block({ block }: { block: FaqBlock }) {
  if (block.type === "parrafo") {
    return <p>{block.texto}</p>;
  }
  if (block.type === "pasos") {
    return (
      <ol className="list-decimal pl-5 flex flex-col gap-1.5 marker:text-[var(--color-muted)]">
        {block.pasos.map((paso) => (
          <li key={paso}>{paso}</li>
        ))}
      </ol>
    );
  }
  return (
    <div className="rounded-xl bg-[var(--color-background)] border border-[var(--color-border)] p-3">
      <p className="font-medium">{block.titulo}</p>
      <p className="mt-1 text-[var(--color-muted)]">{block.texto}</p>
    </div>
  );
}

export default function AyudaPage() {
  return (
    <div className="flex flex-col gap-4">
      <header>
        <h1 className="text-2xl font-semibold font-display">Preguntas frecuentes</h1>
        <p className="text-[15px] text-[var(--color-muted)] mt-1">
          Situaciones habituales y cómo resolverlas en la app.
        </p>
      </header>

      {FAQ_CATEGORIES.map((categoria, index) => {
        const entries = FAQ.filter((entry) => entry.categoria === categoria);
        if (entries.length === 0) return null;
        return (
          <section key={categoria} className="flex flex-col gap-2" aria-labelledby={`faq-categoria-${index}`}>
            <h2 id={`faq-categoria-${index}`} className="font-medium">
              {categoria}
            </h2>
            {entries.map((entry) => (
              // Mismo aspecto que Card, pero sin su relleno: el área táctil es todo el <summary>.
              <details
                key={entry.id}
                id={entry.id}
                className="group scroll-mt-20 rounded-[var(--radius-lg)] bg-[var(--color-surface)] shadow-[var(--shadow-raised)]"
              >
                  <summary className="flex cursor-pointer list-none items-start justify-between gap-3 p-4 font-medium [&::-webkit-details-marker]:hidden">
                    <span>{entry.pregunta}</span>
                    <span
                      aria-hidden="true"
                      className="text-[var(--color-primary-text)] text-lg leading-6 transition-transform group-open:rotate-90"
                    >
                      ›
                    </span>
                  </summary>
                  <div className="flex flex-col gap-3 px-4 pb-4 text-[15px]">
                    {entry.respuesta.map((block, i) => (
                      <Block key={i} block={block} />
                    ))}
                  </div>
              </details>
            ))}
          </section>
        );
      })}
    </div>
  );
}
