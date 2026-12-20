/** The block library: each block is a description file; a new block (or a new version of one) is a new file here. */
import type { Block } from './format.js';
import { binderSolution } from './binder-solution.js';
import { CONTROL_BLOCKS } from './control.js';
import { SOLID_CONTROL_BLOCKS } from './solid-control.js';
import { blendUniformity } from './blend-uniformity.js';
import { charge } from './charge.js';
import { check } from './check.js';
import { coat } from './coat.js';
import { coatingSuspension } from './coating-suspension.js';
import { compress } from './compress.js';
import { bilayerCompress } from './bilayer-compress.js';
import { compressionRelease } from './compression-release.js';
import { contentUniformity } from './content-uniformity.js';
import { densityFlow } from './density-flow.js';
import { disintegration } from './disintegration.js';
import { dissolution } from './dissolution.js';
import { dissolutionEr } from './dissolution-er.js';
import { dryConstant } from './dry-constant.js';
import { dryMix } from './dry-mix.js';
import { dry } from './dry.js';
import { friability } from './friability.js';
import { granulate } from './granulate.js';
import { lineClearance } from './line-clearance.js';
import { labTests } from './lab-tests.js';
import { lubricate } from './lubricate.js';
import { curing } from './curing.js';
import { drugLayering } from './drug-layering.js';
import { hotMeltExtrusion } from './hot-melt-extrusion.js';
import { mill } from './mill.js';
import { mix } from './mix.js';
import { mixToTarget } from './mix-to-target.js';
import { polishPrint } from './polish-print.js';
import { pressSetup } from './press-setup.js';
import { rollerCompact } from './roller-compact.js';
import { deviceAssembly } from './device-assembly.js';
import { punchDieCheck } from './punch-die-check.js';
import { qaSample } from './qa-sample.js';
import { sieveAnalysis } from './sieve-analysis.js';
import { sieve, sieveV1 } from './sieve.js';
import { sift } from './sift.js';
import { sprayCoat } from './spray-coat.js';
import { sugarCoat } from './sugar-coat.js';
import { stageYield } from './stage-yield.js';
import { subBatchCombine } from './sub-batch-combine.js';
import { tabletReconciliation } from './tablet-reconciliation.js';
import { uniformityByWeight } from './uniformity-by-weight.js';
import { weigh } from './weigh.js';
import { bulkIssue } from './bulk-issue.js';
import { cartonCheck } from './carton-check.js';
import { codingCheck } from './coding-check.js';
import { destruction } from './destruction.js';
import { finishedGoods } from './finished-goods.js';
import { formingCheck } from './forming-check.js';
import { leakTest } from './leak-test.js';
import { lineSetup } from './line-setup.js';
import { onlineInspection } from './online-inspection.js';
import { packClearance } from './pack-clearance.js';
import { packClearanceAfter } from './pack-clearance-after.js';
import { PACK_CONTROL_BLOCKS } from './pack-control.js';
import { packMaterialIssue } from './pack-material-issue.js';
import { packMaterialReturn } from './pack-material-return.js';
import { printedReconciliation } from './printed-reconciliation.js';
import { serialReceived } from './serial-received.js';
import { serialReconciliation } from './serial-reconciliation.js';
import { serialSample } from './serial-sample.js';
import { visionChallenge } from './vision-challenge.js';

export type { Block, BlockField, BlockSetting } from './format.js';
export { asked, labelled, masterTexts } from './format.js';
// In the order of a process: dispensing and preparation, granulation and blending, compression and its tests,
// coating, then the steps of any stage.
export const BLOCKS: readonly Block[] = [
  weigh, charge, sift, binderSolution, coatingSuspension, dryMix, mix, mixToTarget, granulate, rollerCompact, hotMeltExtrusion, mill, dry, dryConstant, curing, sieveV1, sieve, lubricate,
  subBatchCombine, blendUniformity, densityFlow, sieveAnalysis, punchDieCheck, pressSetup, compressionRelease, compress, bilayerCompress,
  friability, disintegration, dissolution, dissolutionEr, uniformityByWeight, contentUniformity, labTests, coat, sprayCoat, sugarCoat, drugLayering, polishPrint, check, qaSample,
  stageYield, tabletReconciliation, lineClearance,
  // Client review, 19 Dec 2026 (from Injectables): the controls at the line and the critical parameters.
  ...CONTROL_BLOCKS, ...SOLID_CONTROL_BLOCKS,
  // Any edition: assembling devices (autoinjectors, safety syringes, inhalers) from a component lot.
  deviceAssembly,
  // TrueBatch Tablets Packing, in the order of a packing record.
  bulkIssue, packMaterialIssue, packClearance, lineSetup, visionChallenge, serialReceived, codingCheck, formingCheck, leakTest, onlineInspection,
  cartonCheck, serialSample, finishedGoods, printedReconciliation, packMaterialReturn, serialReconciliation, destruction, packClearanceAfter,
  // Client review, 20 Dec 2026: the controls of an auditable packing record.
  ...PACK_CONTROL_BLOCKS,
];
// The blocks either product's masters may use besides its own.
export const GENERAL_BLOCKS = ['check', 'qa-sample', 'recipe-select', 'sensor-challenge'];
/** The blocks a master offers: a packing master's (it has a pack) or a tablet master's. */
export const blocksFor = (packing: boolean) => BLOCKS.filter((b) => GENERAL_BLOCKS.includes(b.id) || !!b.packing === packing);

export function findBlock(ref: { id: string; version: number }): Block | undefined {
  return BLOCKS.find((b) => b.id === ref.id && b.version === ref.version);
}

/** The latest version of a block (loop round 5: Sieve or mill version 2); a new master step takes it. */
export function latestBlock(id: string): Block | undefined {
  return BLOCKS.filter((b) => b.id === id).reduce<Block | undefined>((a, b) => (a && a.version > b.version ? a : b), undefined);
}
