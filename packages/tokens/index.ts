/** Design tokens for JS consumers (charts, canvas, native). Mirrors tokens.css. */
export const modes = ["dark", "light"] as const;
export type Mode = (typeof modes)[number];
export const brand = "#E8452C";
export const fonts = {
  display: '"Archivo", system-ui, -apple-system, "Segoe UI", sans-serif',
  mono: '"IBM Plex Mono", ui-monospace, "SFMono-Regular", Menlo, monospace',
};
export const colors: Record<Mode, Record<string, string>> = {
  light: { bg: "#E9E1CD", s1: "#F6F1E4", s2: "#DCD3BD", ink: "#161512", gain: "#2C6A45", loss: "#C2391A", warn: "#8F5A0C" },
  dark: { bg: "#11100E", s1: "#1A1916", s2: "#25231F", ink: "#ECE5D2", gain: "#8FCFA2", loss: "#FF7650", warn: "#EBB352" },
};
