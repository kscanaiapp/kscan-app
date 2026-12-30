/**
 * The Scanner findings Elise's context has no field of its own for: brand and pattern.
 * (Secondary colors already travel in `metadata.color`, joined by the Scanner mapper.)
 *
 * A brand is stated as fact only when the Scanner read it with high confidence; otherwise
 * it is offered as possible. An undetermined value is left out, never sent as text.
 * These come first: the server keeps the first eight descriptors.
 */
type ScannerMetadata = {
  brand?: string | null;
  brandConfidence?: string | null;
  pattern?: string | null;
};

const MAX_VALUE_CHARS = 60;
const UNDETERMINED = /^(unknown|none|null|undefined|n\/a)$/i;

function known(value: unknown): string | null {
  const text = typeof value === 'string' ? value.trim() : '';
  return text && !UNDETERMINED.test(text) ? text.slice(0, MAX_VALUE_CHARS) : null;
}

export function scanPatternDetail(metadata: ScannerMetadata | null | undefined): string[] {
  const pattern = known(metadata?.pattern);
  return pattern ? [`Pattern: ${pattern}`] : [];
}

export function scanGarmentDetails(metadata: ScannerMetadata | null | undefined): string[] {
  const brand = known(metadata?.brand);
  return [
    ...(brand ? [`${metadata?.brandConfidence === 'high' ? 'Brand' : 'Possible brand'}: ${brand}`] : []),
    ...scanPatternDetail(metadata),
  ];
}
