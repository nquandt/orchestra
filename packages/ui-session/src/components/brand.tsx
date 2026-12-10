import type { ReactNode } from "react";

export const BRAND_BACKGROUND = "#18181b";
export const BRAND_GOLD = "#e8c070";
export const BRAND_TILE_RADIUS = 14;
export const BRAND_STROKE_WIDTH = 6;

export const SAND_MARK = {
  path: "M15 43C23 31 29 43 37 35S49 27 53 33",
  dot: { cx: 20, cy: 22, r: 4 },
} as const;

export const ORCHESTRA_MARK = {
  path: "M17 43V23M27 43V17M37 43V27M47 43V21",
} as const;

type BrandName = "sand" | "orchestra";

function BrandFrame({ className, label, decorative, children }: {
  className: string;
  label?: string;
  decorative?: boolean;
  children: ReactNode;
}) {
  return (
    <svg
      viewBox="0 0 64 64"
      className={className}
      aria-label={label}
      aria-hidden={decorative || undefined}
      role={label ? "img" : undefined}
    >
      <rect width="64" height="64" rx={BRAND_TILE_RADIUS} className="fill-foreground" />
      {children}
    </svg>
  );
}

export function SandMark({ className = "size-6" }: { className?: string }) {
  return (
    <BrandFrame className={className} label="sand">
      <path d={SAND_MARK.path} stroke={BRAND_GOLD} strokeWidth={BRAND_STROKE_WIDTH} fill="none" strokeLinecap="round" />
      <circle {...SAND_MARK.dot} fill={BRAND_GOLD} />
    </BrandFrame>
  );
}

export function OrchestraMark({ className = "size-6" }: { className?: string }) {
  return (
    <BrandFrame className={className} decorative>
      <path d={ORCHESTRA_MARK.path} stroke={BRAND_GOLD} strokeWidth={BRAND_STROKE_WIDTH} strokeLinecap="round" />
    </BrandFrame>
  );
}

function glyphSvg(name: BrandName): string {
  if (name === "sand") {
    const { path, dot } = SAND_MARK;
    return `<path d="${path}" stroke="${BRAND_GOLD}" stroke-width="${BRAND_STROKE_WIDTH}" fill="none" stroke-linecap="round"/><circle cx="${dot.cx}" cy="${dot.cy}" r="${dot.r}" fill="${BRAND_GOLD}"/>`;
  }
  return `<path d="${ORCHESTRA_MARK.path}" stroke="${BRAND_GOLD}" stroke-width="${BRAND_STROKE_WIDTH}" stroke-linecap="round"/>`;
}

export function brandIconSvg(name: BrandName): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="${BRAND_TILE_RADIUS}" fill="${BRAND_BACKGROUND}"/>${glyphSvg(name)}</svg>`;
}
