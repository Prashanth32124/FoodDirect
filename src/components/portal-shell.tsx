import Link from "next/link";
import { ArrowLeft, CheckCircle2 } from "lucide-react";
import { BrandLogo } from "@/components/brand-logo";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";

interface PortalLink {
  href: string;
  label: string;
}

const ALL_PORTALS: PortalLink[] = [
  { href: "/app", label: "Customer" },
  { href: "/driver", label: "Driver" },
  { href: "/merchant", label: "Merchant" },
  { href: "/admin", label: "Admin" },
];

export interface PortalShellProps {
  roleLabel: string;
  title: string;
  description: string;
  activePath: string;
  capabilities: string[];
  phaseNote: string;
  footerAction?: React.ReactNode;
}

export function PortalShell({
  roleLabel,
  title,
  description,
  activePath,
  capabilities,
  phaseNote,
  footerAction,
}: PortalShellProps) {
  const otherPortals = ALL_PORTALS.filter((p) => p.href !== activePath);

  return (
    <div className="min-h-dvh bg-muted">
      <header className="sticky top-0 z-10 border-b border-primary/15 bg-primary text-primary-foreground">
        <div className="mx-auto flex h-14 max-w-md items-center justify-between px-4 md:max-w-3xl">
          <Link
            href="/"
            className="inline-flex items-center gap-2 text-sm font-medium text-primary-foreground/90 transition-colors hover:text-primary-foreground"
          >
            <ArrowLeft className="size-4" />
            <BrandLogo size={24} />
            <span>Food Direct</span>
          </Link>
          <Badge className="bg-accent text-accent-foreground hover:bg-accent">
            {roleLabel}
          </Badge>
        </div>
      </header>

      <main className="mx-auto flex max-w-md flex-col gap-4 px-4 py-6 md:max-w-3xl">
        <Card className="border-border bg-card shadow-sm">
          <CardHeader className="space-y-1.5">
            <CardTitle className="text-xl font-bold text-primary">
              {title}
            </CardTitle>
            <CardDescription className="text-sm text-muted-foreground">
              {description}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="rounded-lg border border-accent/25 bg-accent/5 p-3 text-xs font-medium text-primary">
              {phaseNote}
            </div>

            <div className="space-y-2.5">
              <h2 className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                Planned Capabilities
              </h2>
              <ul className="space-y-2">
                {capabilities.map((item) => (
                  <li
                    key={item}
                    className="flex items-start gap-2.5 text-sm text-foreground"
                  >
                    <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-accent" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>

            <Separator />

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-2">
                <p className="text-xs font-medium text-muted-foreground">
                  Switch Portal
                </p>
                <div className="flex flex-wrap gap-2">
                  {otherPortals.map((portal) => (
                    <Link
                      key={portal.href}
                      href={portal.href}
                      className="inline-flex h-8 items-center rounded-md border border-border bg-background px-3 text-xs font-medium text-primary transition-colors hover:border-accent hover:text-accent"
                    >
                      {portal.label}
                    </Link>
                  ))}
                  <Link
                    href="/login"
                    className="inline-flex h-8 items-center rounded-md border border-border bg-background px-3 text-xs font-medium text-muted-foreground transition-colors hover:border-primary hover:text-primary"
                  >
                    Sign In
                  </Link>
                </div>
              </div>
              {footerAction}
            </div>
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
