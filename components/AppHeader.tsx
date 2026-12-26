import Link from "next/link";
import { getCurrentUserAndHome } from "@/lib/home";
import { HomeSwitcher } from "@/components/HomeSwitcher";
import { Icon } from "@/components/icons/Icon";

export async function AppHeader() {
  const { homeId, homeName, homes } = await getCurrentUserAndHome();

  return (
    <header className="sticky top-0 z-10 bg-[var(--color-header)] border-b border-[var(--color-border)]">
      <div className="max-w-md w-full mx-auto px-4 py-2 flex items-center justify-between gap-2">
        {/* Preguntas frecuentes, accesibles desde cualquier página. */}
        <Link
          href="/ayuda"
          aria-label="Preguntas frecuentes"
          title="Preguntas frecuentes"
          className="-ml-2 h-11 px-2 flex items-center gap-1.5 rounded-md text-[15px] font-medium text-[var(--color-primary-text)] hover:bg-[color-mix(in_srgb,var(--color-text)_6%,transparent)]"
        >
          <Icon name="ayuda" size={22} />
          FAQ
        </Link>
        <HomeSwitcher currentHomeId={homeId} currentHomeName={homeName} homes={homes} />
      </div>
    </header>
  );
}
