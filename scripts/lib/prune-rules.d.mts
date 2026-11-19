export interface DropItem {
  path: string;
  kind: 'dir' | 'file';
  bytes: number;
}

export interface DropReport {
  stage: string;
  drops: DropItem[];
  protected: Array<{ path: string; reason: string; by: string }>;
  files: number;
  dirs: number;
  bytes: number;
}

export const DROP_DIR_NAMES: Set<string>;
export const DROP_EXTENSIONS: Set<string>;
export const DROP_ALWAYS_DIRS: Set<string>;
export const KEEP_NAMES: Set<string>;
export const REQUIRED_PAYLOAD_FILES: string[];
export const REQUIRED_ROOTFS_FILES: string[];
export const REQUIRED_RUNTIME_FILES: string[];
export const OPTIONAL_RUNTIME_FILES: string[];

export function collectDrops(stage: string): DropReport;
export function missingFiles(stage: string, required?: string[]): string[];
export function requiredWouldBeDropped(
  stage: string,
  report: DropReport,
  required?: string[],
): string[];
export function isSafeAfterPrune(report: DropReport, rel: string): boolean;
export function toPosix(p: string): string;
