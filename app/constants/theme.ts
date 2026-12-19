import type { CSSProperties } from "react";

/**
 * Shared Rizzbot design tokens — warm cream canvas, crisp paper cards,
 * dark espresso ink, terracotta accent, hairline shadow-as-border craft.
 */
export const THEME = {
  bg: "#F5EFE6",
  surface: "#FDFAF5",
  surfaceMuted: "#FBF6EE",
  surfaceTint: "#F5E8E0",
  ink: "#1A1208",
  inkSecondary: "#56483C",
  inkMuted: "#6B5E52",
  inkSubtle: "#746354",
  accent: "#A8401C",
  accentBright: "#C8522A",
  accentText: "#9E3B1A",
  borderHairline: "rgba(26,18,8,0.08)",
  divider: "1px solid rgba(26,18,8,0.06)",
  cardShadow: "0 0 0 1px rgba(26,18,8,0.08), 0 1px 2px rgba(26,18,8,0.03)",
  cardShadowRaised: "0 0 0 1px rgba(26,18,8,0.09), 0 8px 24px rgba(26,18,8,0.08)",
  fontSans: "'DM Sans', sans-serif",
  fontSerif: "'Cormorant Garamond', Georgia, serif",
  fontMono: "'JetBrains Mono', monospace",
} as const;

export const SURFACE_CARD: CSSProperties = {
  backgroundColor: THEME.surface,
  borderRadius: 12,
  boxShadow: THEME.cardShadow,
};
