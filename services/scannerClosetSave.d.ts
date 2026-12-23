export function isScanInCloset(scanId: string | null | undefined): Promise<boolean>;
export function addScanToCloset(input: {
  scanId: string | null | undefined;
  saveScanFirst?: () => Promise<string | null>;
}): Promise<{ ok: boolean; reason?: string }>;
