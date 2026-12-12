// §21.1: hand-picked tile colors for a few shops, used only if the logo is readable on them.
// Every code is read from the shop's own logo or official site (never from other apps' catalogs).
export const COLOR_OVERRIDES: Readonly<Record<string, string>> = {
  // Red of the Conad brand (the wordmark of the official logo; also the color of our shop list).
  // The flower icon alone is readable on it, outline included (the orange of the flower is not).
  "conad.it": "#E2001A",
  // Blue background of the lidl.it logo.
  "lidl.it": "#0050A8",
};

/** Override for a normalized domain ("conad.it"), or null. */
export function colorOverride(domain: string | null | undefined): string | null {
  return (domain && COLOR_OVERRIDES[domain.toLowerCase()]) || null;
}
