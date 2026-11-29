import { describe, expect, it } from 'vitest';
import { findBlock } from '../shared/blocks/index.js';
import { balanceCapacity, dispensingRooms, emptyNote, machineRefusal, untypedNote } from '../shared/engine/picks.js';
import { SKELETON_LIST, packingStages, skeletonStages } from '../web/src/designer/skeletons.js';
import { pack } from './packing-fixture.js';

// The equipment and instrument types of the demo master data (owner's list, 15 Nov 2026), with a few real types that
// share a word with them and must not be offered (filter press, air compressor, dry heat steriliser, case packer).
const TYPES = ['Balance', 'Analytical balance', 'Micro balance', 'IPC balance', 'Platform balance', 'Bin blender', 'Blender', 'Auto coater', 'Blister packer',
  'Strip packer', 'High speed blister line', 'Rapid mixer granulator', 'Fluid bed dryer', 'Tablet compression machine', 'Tablet press', 'Cold forming machine',
  'Filter press', 'Air compressor', 'Dry heat steriliser', 'Case packer', 'Sifter', 'Multimill', 'Friabilator', 'Disintegration tester', 'Manufacturing vessel'];
const MACHINES = TYPES.map((type, i) => ({ code: `EQ-${i}`, type, room: null }));
const BALANCES = ['Balance', 'IPC balance', 'Platform balance'];
const BLENDERS = ['Bin blender', 'Blender'];
const LINES = ['Blister packer', 'Strip packer', 'High speed blister line', 'Cold forming machine'];
const OFFERS: Record<string, string[]> = {
  'weigh.balance': BALANCES, 'lubricate.balance': BALANCES, 'lubricate.machine': BLENDERS, 'blend-uniformity.machine': BLENDERS,
  'dry-mix.machine': [...BLENDERS, 'Rapid mixer granulator'], 'granulate.machine': ['Rapid mixer granulator'], 'dry.machine': ['Fluid bed dryer'],
  'compress.machine': ['Tablet compression machine', 'Tablet press'], 'spray-coat.machine': ['Auto coater'], 'sift.machine': ['Sifter'],
  'sieve.machine': ['Sifter', 'Multimill'], 'binder-solution.machine': ['Manufacturing vessel'], 'coating-suspension.machine': ['Manufacturing vessel'],
  'charge.machine': [...BLENDERS, 'Rapid mixer granulator', 'Fluid bed dryer', 'Manufacturing vessel'], 'friability.machine': ['Friabilator'], 'disintegration.machine': ['Disintegration tester'],
  'bulk-issue.line': LINES, 'pack-clearance.line': LINES, 'pack-clearance-after.line': LINES,
  'line-setup.machine2': [...LINES, 'Case packer'], 'line-setup.machine3': [...LINES, 'Case packer'], 'line-setup.machine4': [...LINES, 'Case packer'],
};

describe('machine pickers on the demo master-data types', () => {
  const header = { productItemId: 'p', productCode: 'P', productName: 'P', batchSize: '100000', coreWeightMg: '250.0' };
  // The types alone: here every stage allows any room (the rooms are tested below).
  const stages = [...SKELETON_LIST.flatMap((s) => skeletonStages(s.id, header)), ...packingStages(pack())].map((s) => ({ ...s, roomTypes: [] }));

  it('TB-11 every machine field of the skeletons and the packing skeleton offers the machines of its kind, never a QC lab balance', () => {
    const seen = new Set<string>();
    for (const stage of stages) for (const st of stage.steps) {
      for (const f of findBlock(st.block)!.fields.filter((x) => x.kind === 'machine')) {
        const key = `${st.block.id}.${f.name}`;
        seen.add(key);
        expect([key, MACHINES.filter((m) => !machineRefusal(stage, f, m, [])).map((m) => m.type)]).toEqual([key, OFFERS[key]]);
      }
    }
    expect([...seen].sort()).toEqual(Object.keys(OFFERS).sort());
  });

  it('TB-11 an analytical balance is refused on the floor with the reason', () => {
    const stage = stages[0]!;
    const balance = findBlock({ id: 'weigh', version: 1 })!.fields.find((f) => f.name === 'balance')!;
    expect(machineRefusal(stage, balance, { code: 'QC-BAL-1', type: 'Analytical balance', room: null }, [])).toBe('QC-BAL-1 is not a balance (master data: Analytical balance)');
  });

  // The demo's rooms and balances (master data, 15 Nov 2026): IN-BAL-03/04 stand in RM-101 (Dispensing), IN-BAL-05 in
  // RM-105 (Compression), IN-BAL-01/02/06 in RM-110 (QC), INQ-BAL-07 in RM-601 (Microbiology), and the liquids block's
  // INL-BAL-01 in RM-301 (Liquid dispensing).
  const ROOMS = [{ code: 'RM-101', area: 'Dispensing' }, { code: 'RM-103', area: 'Granulation' }, { code: 'RM-105', area: 'Compression' },
    { code: 'RM-107', area: 'Coating' }, { code: 'RM-108', area: 'Packing' }, { code: 'RM-110', area: 'QC' }, { code: 'RM-601', area: 'Microbiology' },
    { code: 'RM-301', area: 'Liquid dispensing' }];
  const BALS = [['IN-BAL-03', 'RM-101'], ['IN-BAL-04', 'RM-101'], ['IN-BAL-05', 'RM-105'], ['IN-BAL-01', 'RM-110'], ['INQ-BAL-07', 'RM-601'], ['INL-BAL-01', 'RM-301']]
    .map(([code, room]) => ({ code: code!, type: 'Balance', room }));
  const field = (block: string, name: string) => findBlock({ id: block, version: 1 })!.fields.find((f) => f.name === name)!;

  it('TB-11 a balance is offered in the master\'s dispensing rooms, with those of the stage\'s rooms; INL-BAL-01 of the liquids block is not; never a QC or laboratory balance', () => {
    const stage = { ...stages[0]!, roomTypes: ['Granulation', 'Coating'], machineTypes: ['Granulator', 'Coater'] };
    const offered = (block: string, s = stage, dispensing = ['RM-101']) => BALS.filter((b) => !machineRefusal(s, field(block, 'balance'), b, ROOMS, dispensing)).map((b) => b.code);
    expect(offered('weigh')).toEqual(['IN-BAL-03', 'IN-BAL-04']);
    expect(offered('lubricate', { ...stage, roomTypes: ['Compression'] })).toEqual(['IN-BAL-03', 'IN-BAL-04', 'IN-BAL-05']);
    expect(offered('weigh', stage, ['RM-301'])).toEqual(['INL-BAL-01']);
    expect(offered('weigh', { ...stage, roomTypes: [] })).toEqual(['IN-BAL-03', 'IN-BAL-04', 'IN-BAL-05', 'INL-BAL-01']);
    expect(machineRefusal(stage, field('weigh', 'balance'), BALS[5]!, ROOMS, ['RM-101'])).toBe('INL-BAL-01 stands in RM-301, neither in a dispensing room of the master nor in a room this stage allows (Granulation, Coating)');
    expect(machineRefusal(stage, field('weigh', 'balance'), BALS[3]!, ROOMS, ['RM-101'])).toBe('IN-BAL-01 stands in RM-110 (QC), a laboratory area: weigh with a balance of a dispensing room of the master or of a room this stage allows');
    // A version made before the setting: the rooms whose area is exactly "Dispensing".
    const old = { header: { productItemId: 'p', productCode: 'P', productName: 'P', batchSize: '1', coreWeightMg: '1' } };
    expect(dispensingRooms(old, ROOMS)).toEqual(['RM-101']);
    expect(dispensingRooms({ header: { ...old.header, dispensingRooms: ['RM-102'] } }, ROOMS)).toEqual(['RM-102']);
  });

  it('TB-11 a packing line is offered only standing in a room the stage allows; one with no type is named in the note', () => {
    const stage = { ...stages[0]!, roomTypes: ['Packing'] };
    const line = field('pack-clearance', 'line');
    const lines = [{ code: 'EQ-BLS-01', type: 'Blister packer', room: 'RM-108' }, { code: 'EQ-X', type: 'Blister packer', room: 'RM-107' },
      { code: 'CFORM-01', type: 'Blister packer', room: null }, { code: 'CFORM-BL-01', type: null, room: 'RM-108' }];
    expect(lines.map((m) => machineRefusal(stage, line, m, ROOMS))).toEqual([null, 'EQ-X stands in RM-107, not in a room this stage allows (Packing)',
      'CFORM-01 stands in no room in master data, so it is not in a room this stage allows (Packing)', 'CFORM-BL-01 has no type in master data, so it is not offered as a packing line']);
    expect(untypedNote(line, lines)).toBe('1 machine has no type in master data, so it is not offered.');
  });

  it('TB-11 an empty machine picker says why: where the machines of its type stand, or that master data has none (17 Nov 2026 run, F17)', () => {
    const stage = { ...stages[0]!, roomTypes: ['RM-105'] };
    const tester = field('disintegration', 'machine');
    const all = [{ code: 'IN-DT-01', type: 'Disintegration tester', room: 'RM-110' }, { code: 'BAL-X', type: null, room: null }, { code: 'EQ-CMP-01', type: 'Tablet press', room: 'RM-105' }];
    expect(emptyNote(stage, tester, all, ROOMS)).toBe('No disintegration tester can be used here: IN-DT-01 stands in RM-110, not in a room this stage allows (RM-105). '
      + '1 machine has no type in master data, so it is not offered. Engineering moves one into a room this stage allows, or adds one, in master data (LEAD shows where each stands).');
    expect(emptyNote(stage, tester, all.slice(1), ROOMS)).toBe('Master data has no active disintegration tester. 1 machine has no type in master data, so it is not offered. Engineering adds it in master data.');
  });
});

describe('A8 pickers: a bilayer press and a balance for the quantity weighed (fix round 21 Nov 2026)', () => {
  const stage = { key: 's', name: 'S', kind: 'normal' as const, roomTypes: [], machineTypes: [], role: '', uses: [], steps: [] };
  it('a field that needs a capability takes only machines whose type or name names it', () => {
    const f = { name: 'machine', label: 'Bilayer tablet press', kind: 'machine' as const, types: ['press'], capability: ['bilayer', 'trilayer'] };
    const presses = [{ code: 'EQ-CMP-01', type: 'Tablet press', name: 'Rotary tablet press 27 station' }, { code: 'EQ-CMP-03', type: 'Tablet press', name: 'Rotary tablet press 45 station (bilayer)' },
      { code: 'EQ-TLP-01', type: 'Trilayer tablet press', name: 'Trilayer press' }];
    expect(presses.filter((m) => !machineRefusal(stage, f, m, [])).map((m) => m.code)).toEqual(['EQ-CMP-03', 'EQ-TLP-01']);
    expect(machineRefusal(stage, f, presses[0]!, [])).toBe('EQ-CMP-01 is not a bilayer machine (master data: Tablet press, Rotary tablet press 27 station)');
  });
  it('a balance is offered when the quantity is within its capacity and at least 0.5 % of it; a name without a capacity is not checked', () => {
    const f = findBlock({ id: 'weigh', version: 1 })!.fields.find((x) => x.name === 'balance')!;
    const bal = [{ code: 'IN-BAL-03', type: 'Balance', name: 'Platform balance 300 kg' }, { code: 'IN-BAL-04', type: 'Balance', name: 'Precision balance 6 kg' },
      { code: 'IN-BAL-05', type: 'Balance', name: 'IPC balance (tablet weight)' }];
    expect(balanceCapacity(bal[0]!)).toBe(300);
    expect(balanceCapacity({ code: 'x', name: 'Analytical balance 220 g' })).toBeCloseTo(0.22);
    // End-to-end run 29 Nov 2026: the readability in a name is never the capacity (the names of the demo master data).
    expect(balanceCapacity({ code: 'BAL-201-02', name: 'Dispensing balance 3 kg, 0.01 g (sterile dispensing booth)' })).toBe(3);
    expect(balanceCapacity({ code: 'IN-BAL-07', name: 'Dispensing balance (readability 0.001 g) 620 g' })).toBeCloseTo(0.62);
    expect(balanceCapacity({ code: 'BAL-201-01', name: 'Dispensing balance 32 kg (sterile dispensing booth)' })).toBe(32);
    expect(balanceCapacity({ code: 'INQ-MIB-01', name: 'Micro balance 6 g' })).toBeCloseTo(0.006);
    expect(balanceCapacity({ code: 'x', name: 'Balance, readability 0.01 g' })).toBeNull();
    expect(machineRefusal(stage, f, { code: 'BAL-201-02', type: 'Balance', name: 'Dispensing balance 3 kg, 0.01 g (sterile dispensing booth)' }, [], [], { value: '0.265', unit: 'kg' })).toBeNull();
    expect(machineRefusal(stage, f, { code: 'BAL-201-02', type: 'Balance', name: 'Dispensing balance 3 kg, 0.01 g (sterile dispensing booth)' }, [], [], { value: '3.5', unit: 'kg' }))
      .toBe('BAL-201-02 weighs at most 3 kg: 3.5 kg is too much for it');
    const offered = (value: string, unit: string) => bal.filter((m) => !machineRefusal(stage, f, m, [], [], { value, unit })).map((m) => m.code);
    expect(offered('0.04', 'kg')).toEqual(['IN-BAL-04', 'IN-BAL-05']);
    expect(offered('12.000', 'kg')).toEqual(['IN-BAL-03', 'IN-BAL-05']);
    expect(offered('3.26', 'kg')).toEqual(['IN-BAL-03', 'IN-BAL-04', 'IN-BAL-05']);
    expect(machineRefusal(stage, f, bal[0]!, [], [], { value: '0.04', unit: 'kg' })).toBe('IN-BAL-03 is a 300 kg balance. Rule: a balance may weigh no less than 0.5 % of its capacity, so at least 1.5 kg on this one. 0.04 kg is less: use a smaller balance');
    expect(machineRefusal(stage, f, bal[1]!, [], [], { value: '12', unit: 'kg' })).toBe('IN-BAL-04 weighs at most 6 kg: 12 kg is too much for it');
    expect(machineRefusal(stage, f, bal[0]!, [])).toBeNull();
  });
});

describe('pre-demo sweep: the packing line picker follows the pack type', () => {
  it('a blister pack is offered blister and forming machines, not a strip packer or a bottle line; a cartoner or a "packing line" fits any', async () => {
    const { findBlock } = await import('../shared/blocks/index.js');
    const { packLineRefusal } = await import('../shared/engine/picks.js');
    const f = findBlock({ id: 'bulk-issue', version: 1 })!.fields.find((x) => x.name === 'line')!;
    const m = (code: string, type: string, name = '') => ({ code, type, name });
    expect(packLineRefusal(f, m('CFORM-01', 'Blister packer', 'Cold-form (alu-alu) blister machine'), 'blister')).toBeNull();
    expect(packLineRefusal(f, m('EQ-STP-01', 'Strip packer'), 'blister')).toBe('EQ-STP-01 (Strip packer) is not a line for a blister pack');
    expect(packLineRefusal(f, m('EQ-TCT-01', 'Tablet counter'), 'blister')).not.toBeNull();
    expect(packLineRefusal(f, m('EQ-TCT-01', 'Tablet counter'), 'bottle')).toBeNull();
    expect(packLineRefusal(f, m('PL-01', 'Packing line'), 'strip')).toBeNull();
    expect(packLineRefusal(f, m('CT-01', 'Cartoner'), 'blister')).toBeNull();
  });
});

describe('a balance for single tablets weighed in mg (end-to-end run 30 Nov 2026)', () => {
  it('uniformity by weight takes a balance of at most 1 kg by its name, or one whose name gives no capacity; never a platform balance', () => {
    const stage = { key: 's', name: 'S', roomTypes: [], machineTypes: [], steps: [] } as never;
    const f = findBlock({ id: 'uniformity-by-weight', version: 1 })!.fields.find((x) => x.name === 'balance')!;
    // The demo's balances of the dispensing and IPC rooms (master data names and types).
    const demo = [['IN-BAL-03', 'Platform balance 300 kg', 'Balance'], ['IN-BAL-04', 'Precision balance 6 kg', 'Balance'],
      ['IN-BAL-07', 'Dispensing balance (readability 0.001 g) 620 g', 'Balance'], ['INC-BAL-01', 'IPC balance (capsule weight, room 1)', 'IPC balance'],
      ['INA-BAL-01', 'Platform balance 1000 kg (API packing)', 'Platform balance'], ['BAL-201-02', 'Dispensing balance 3 kg, 0.01 g (sterile dispensing booth)', 'Balance']]
      .map(([code, name, type]) => ({ code: code!, name, type, room: null }));
    expect(demo.filter((m) => !machineRefusal(stage, f, m, [])).map((m) => m.code)).toEqual(['IN-BAL-07', 'INC-BAL-01']);
    expect(machineRefusal(stage, f, demo[0]!, [])).toBe('IN-BAL-03 weighs up to 300 kg: this step weighs single tablets in mg, on a balance of at most 1 kg (a precision or IPC balance)');
    expect(machineRefusal(stage, f, demo[4]!, [])).toBe('INA-BAL-01 is not a balance (master data: Platform balance)');
    expect(balanceCapacity(demo[2]!)).toBeCloseTo(0.62);
    // The weighing step keeps every balance of its kind: a batch quantity is weighed on a big one.
    const weigh = findBlock({ id: 'weigh', version: 1 })!.fields.find((x) => x.name === 'balance')!;
    expect(machineRefusal(stage, weigh, demo[0]!, [])).toBeNull();
  });
});
