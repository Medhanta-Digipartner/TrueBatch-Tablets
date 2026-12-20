import { machineAcceptance } from './control.js';
import { formingCheck } from './forming-check.js';
import { LINE_OR_MACHINE, type Block, type BlockField } from './format.js';
import { packClearance } from './pack-clearance.js';
import { packClearanceAfter } from './pack-clearance-after.js';

// Client review, 20 Dec 2026: the packing record made as auditable as the batch record (control.ts). Line clearance as
// the whole checklist with LEAD's status of the line, before every stage; the machine accepted for the batch; the right
// bulk tablets and the right printed material at the right line, by their codes; the critical parameters of the
// forming, the sealing and the cartoning, read while the line runs. The recipe and the sensor challenge are the general blocks.

const yes = (name: string, label: string) => ({ name, label, kind: 'yes-no' as const });
const num = (name: string, label: string, unit: string, optional = false) => ({ name, label, kind: 'number' as const, unit, ...(optional ? { optional: true } : {}) });
const cpp = <T extends object>(x: T) => ({ ...x, cpp: true as const });
const fact = (name: string, label: string): BlockField => ({ name, label, kind: 'text', optional: true, pulled: true });
const limit = (name: string, label: string, optional = false) => ({ name, label, kind: 'limit' as const, ...(optional ? { optional: true } : {}) });
const within = (name: string, label: string, value: string, lim: string) => ({ name, label, template: 'C1', args: { value: `$${value}`, limit: `$${lim}` } });
const observe = (name: string, label: string, answers: string[]) => ({ name, label, template: 'C4', args: { question: label, answers: answers.map((a) => `$${a}`), expected: ['yes'] } });


/** Line clearance before a packing stage, version 2: the whole checklist, each point answered by itself. */
export const PACK_LINE_CHECKS = ['noPrevious', 'documentsRemoved', 'coderCleared', 'insideClear', 'rejectsEmpty', 'clean', 'areaClean', 'noOther', 'materialsRight', 'documentsRight', 'instrumentsReady', 'environmentRight', 'peopleReady'];
export const packClearance2: Block = {
  ...packClearance, version: 2, name: 'Line clearance (checklist)',
  instruction: 'Check the line, its machines and the floor around it point by point before the stage starts. Any "no": put it right, or raise a deviation; nothing is brought to the line until a second person has checked the clearance.',
  fields: [
    { name: 'line', label: 'Line or machine', kind: 'machine', types: LINE_OR_MACHINE },
    packClearance.fields.find((f) => f.name === 'previous')!,
    { name: 'cleanedOn', label: 'Cleaned on', kind: 'text' }, { name: 'cleanedBy', label: 'Cleaned by', kind: 'text' },
    fact('state', 'Status in LEAD'), fact('cleanedCheckedBy', 'Cleaning checked and accepted by'), fact('cleanedCheckedOn', 'Cleaning accepted on'), fact('cleanUntil', 'Clean status valid until'), fact('qualification', 'Qualification status'),
    yes('noPrevious', 'No bulk tablets, packs or printed materials of the previous batch on, in or around the line'),
    yes('documentsRemoved', 'Documents, specimens and status boards of the previous batch removed'),
    yes('coderCleared', 'Coder and printing plates cleared of the previous batch data'),
    yes('insideClear', 'Conveyors, magazines, guides and the space under the covers looked into: no loose tablet, label, leaflet or carton'),
    yes('rejectsEmpty', 'Reject bins, collection trays and waste bins empty'),
    yes('clean', 'Line clean, status label in date'),
    yes('areaClean', 'Floor and benches around the line clean'),
    yes('noOther', 'No materials or documents of other products'),
    yes('materialsRight', 'Only the materials of this batch are at the line, labelled with its number'),
    yes('documentsRight', 'This packing record, the approved specimens and the current procedures are at the line'),
    yes('instrumentsReady', 'Code reader, cameras, sensors and check weigher in order, label in date'),
    yes('environmentRight', 'Room temperature and humidity read and within limits'),
    yes('peopleReady', 'People gowned for the area and trained for the line'),
    num('temperature', 'Room temperature', '°C', true), num('humidity', 'Room relative humidity', '%RH', true),
  ],
  settings: [{ name: 'ahu', label: 'Air handling unit of the room (its code; readings from the Historian)', kind: 'text', optional: true }, limit('temperatureLimit', 'Room temperature limits', true), limit('humidityLimit', 'Room humidity limits', true)],
  calcs: [
    { name: 'clearance', label: 'Line clear', template: 'C4', args: { question: 'Line clear', answers: PACK_LINE_CHECKS.map((x) => `$${x}`), expected: ['yes'] } },
    within('temperatureCheck', 'Room temperature', 'temperature?', 'temperatureLimit?'), within('humidityCheck', 'Room humidity', 'humidity?', 'humidityLimit?'),
  ],
};

/** Line clearance after packing, version 2. */
export const PACK_AFTER_CHECKS = ['noLeftover', 'insideClear', 'coderCleared', 'leftoversDone', 'rejectsCounted', 'documentsCollected', 'handedOver'];
export const packClearanceAfter2: Block = {
  ...packClearanceAfter, version: 2, name: 'Line clearance after packing (checklist)',
  fields: [
    ...packClearanceAfter.fields.filter((f) => ['line', 'noLeftover'].includes(f.name)),
    yes('insideClear', 'Conveyors, magazines, guides and the space under the covers looked into: no loose tablet, label, leaflet or carton'),
    ...packClearanceAfter.fields.filter((f) => ['coderCleared', 'leftoversDone'].includes(f.name)),
    yes('rejectsCounted', 'Reject bins emptied, their units counted into the reconciliation'),
    yes('documentsCollected', 'Documents, specimens and status boards of this batch taken off the line'),
    yes('handedOver', 'Status label changed: the line waits for cleaning'),
  ],
  calcs: [{ name: 'clearance', label: 'Line clear', template: 'C4', args: { question: 'Line clear after packing', answers: PACK_AFTER_CHECKS.map((x) => `$${x}`), expected: ['yes'] } }],
};

/** A packing machine's status and how it was accepted, before the stage uses it (control.ts machineAcceptance). */
export const packMachineAcceptance: Block = {
  ...machineAcceptance, id: 'pack-machine-acceptance', name: 'Accept a packing machine for the batch', packing: true,
  fields: machineAcceptance.fields.map((f) => (f.name === 'partsRight' ? { ...f, label: 'Change parts of the right size, intact and fitted' } : f)),
};

/** The right bulk tablets at the right line: the packing order, the trays of bulk tablets and the line, by their codes. */
export const packBatchAtLine: Block = {
  id: 'pack-batch-at-line', version: 1, name: 'Right bulk tablets at the right line (scan)', checker: true, packing: true,
  instruction: 'Scan the code on this packing order\'s label, then the batch label on the containers of bulk tablets, then the code of the line\'s room. A code of another order, batch, product or area is refused.',
  fields: [
    { name: 'scanBatch', label: 'Packing order label (scan its code)', kind: 'text', scan: 'batch' }, { name: 'scanBulk', label: 'Bulk tablets: batch label on the containers (scan its code)', kind: 'text', scan: 'bulk' },
    { name: 'scanRoom', label: 'Room or line (scan its code)', kind: 'text', scan: 'room' },
    fact('foundBatch', 'Packing order the label names'), fact('foundBulk', 'Bulk tablets the label names'), fact('foundRoom', 'Area the code names'),
    yes('intact', 'Containers closed, intact and labelled RELEASED'), yes('match', 'Packing order, bulk tablets and area agree with this record'),
  ],
  settings: [],
  calcs: [observe('matchCheck', 'Right bulk tablets at the right line', ['intact', 'match'])],
};

/** The right printed material at the right line: the issue label of the lot issued to this batch. */
export const packMaterialAtLine: Block = {
  id: 'pack-material-at-line', version: 1, name: 'Right packing material at the right line (scan)', checker: true, packing: true, title: 'Check {material} at the line (scan)',
  instruction: 'Scan the code on the issue label of this material, then the code of the line\'s room, and compare the material with its approved specimen. A label of another batch, material or lot is refused.',
  fields: [
    { name: 'scan', label: 'Issue label of the material (scan its code)', kind: 'text', scan: 'issued' }, { name: 'scanRoom', label: 'Room or line (scan its code)', kind: 'text', scan: 'room' },
    fact('foundMaterial', 'Material the label names'), fact('foundLot', 'Lot the label names'), fact('foundIssued', 'Quantity issued to this batch'), fact('foundRoom', 'Area the code names'),
    yes('specimen', 'Text, artwork and version agree with the approved specimen'), yes('match', 'Batch, material, lot and area agree with this record'),
  ],
  settings: [{ name: 'material', label: 'Packing material', kind: 'material' }],
  calcs: [observe('matchCheck', 'Right packing material at the right line', ['specimen', 'match'])],
};


/** Forming and sealing, version 2: the blister machine's critical parameters in every round, beside the look at the packs. */
export const formingCheck2: Block = {
  ...formingCheck, version: 2, name: 'Blister or strip forming and sealing (critical parameters)',
  instruction: 'Read the blister machine\'s screen while it runs and inspect a strip or blister from each track. Out of limits: stop, put the packs since the last good check aside and raise a deviation.',
  fields: [
    cpp(num('sealTemp', 'Sealing temperature', '°C')), cpp(num('formTemp', 'Forming temperature', '°C')), cpp(num('sealPressure', 'Sealing pressure', 'bar')), cpp(num('speed', 'Blister machine speed', 'units/min')),
    ...formingCheck.fields.filter((f) => ['pockets', 'seal'].includes(f.name)), yes('sensorsOn', 'Empty-pocket camera, foil splice sensor and reject gate on'), formingCheck.fields.find((f) => f.name === 'packingDone')!,
  ],
  settings: [limit('sealLimit', 'Sealing temperature limits'), limit('formLimit', 'Forming temperature limits'), limit('sealPressureLimit', 'Sealing pressure limits'), limit('speedLimit', 'Blister machine speed limits')],
  calcs: [
    cpp(within('sealCheck', 'Sealing temperature', 'sealTemp', 'sealLimit')), cpp(within('formCheck', 'Forming temperature', 'formTemp', 'formLimit')),
    cpp(within('sealPressureCheck', 'Sealing pressure', 'sealPressure', 'sealPressureLimit')), cpp(within('speedCheck', 'Blister machine speed', 'speed', 'speedLimit')),
    formingCheck.calcs.find((c) => c.name === 'packsCheck')!, observe('sensorsCheck', 'Sensors and reject gate on', ['sensorsOn']), formingCheck.calcs.find((c) => c.name === 'finished')!,
  ],
};

/** The critical parameters of the cartoning, read while the cartoner runs. */
export const cartoningRun: Block = {
  id: 'cartoning-run', version: 1, name: 'Cartoning: critical parameters', checker: false, packing: true, stop: 'finished',
  periodic: { maxMinutes: 60, alongside: true },
  instruction: 'Read the cartoner\'s screen and the check weigher while they run. Out of limits: stop, put the packs since the last good check aside and raise a deviation.',
  fields: [
    cpp(num('speed', 'Cartoner speed', 'packs/min')), cpp(num('glueTemp', 'Glue temperature', '°C')), cpp(num('packWeight', 'Pack weight on the check weigher', 'g')),
    num('good', 'Good packs on the counter', 'packs'), num('rejected', 'Packs rejected so far', 'packs'),
    yes('sensorsOn', 'Leaflet sensor, blister counting camera, check weigher and reject gate on'), yes('packingDone', 'Cartoning of the batch is finished (end check)'),
  ],
  settings: [limit('speedLimit', 'Cartoner speed limits'), limit('glueTempLimit', 'Glue temperature limits'), limit('packWeightLimit', 'Pack weight limits')],
  calcs: [
    cpp(within('speedCheck', 'Cartoner speed', 'speed', 'speedLimit')), cpp(within('glueTempCheck', 'Glue temperature', 'glueTemp', 'glueTempLimit')), cpp(within('packWeightCheck', 'Pack weight', 'packWeight', 'packWeightLimit')),
    observe('sensorsCheck', 'Sensors and reject gate on', ['sensorsOn']), observe('finished', 'Cartoning finished', ['packingDone']),
  ],
};

export const PACK_CONTROL_BLOCKS: readonly Block[] = [packClearance2, packClearanceAfter2, packMachineAcceptance, packBatchAtLine, packMaterialAtLine, formingCheck2, cartoningRun];
