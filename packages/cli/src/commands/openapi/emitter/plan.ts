import type {
  EmitFilesResult,
  GeneratedFile,
} from "../../../codegen/fs_sync.ts";
import type { CliDiagnostic } from "../../../runtime/types.ts";
import type { LoweredBundle } from "../ir/types.ts";
import { renderBundleDtsFiles } from "./render_dts.ts";
import {
  type BundleEmitOptions,
  prepareBundleLayout,
  renderBundleCodeFiles,
} from "./render_ts.ts";

export function planGeneratedFiles(
  bundle: LoweredBundle,
  options: BundleEmitOptions,
): GeneratedFile[] {
  const layout = prepareBundleLayout(bundle);
  return [
    ...renderBundleCodeFiles(bundle, options, layout),
    ...renderBundleDtsFiles(bundle, options, layout),
  ];
}

export function attachDiagnostics(
  emitResult: EmitFilesResult,
  diagnostics: readonly CliDiagnostic[],
  operationCount: number,
  schemaCount: number,
) {
  return {
    ...emitResult,
    diagnostics,
    operationCount,
    schemaCount,
  };
}
