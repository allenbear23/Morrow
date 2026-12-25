import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeGroupName,
  buildAdminGroupOptions,
  resolveAdminGroupTarget,
  applyAdminGroupTargetChoice,
} from '../shared/adminGroups.ts';

const OFFICIAL_CK210_ID = 'C' + 'a'.repeat(32);
const OFFICIAL_OTHER_ID = 'C' + 'b'.repeat(32);
const BRIDGE_CK210_MID = 'c0123456789abcdef0123456789abcdef';
const BRIDGE_ONLY_MID = 'c' + '1'.repeat(32);
const BRIDGE_UNLISTED_MID = 'c' + '2'.repeat(32);
const UNLISTED_OFFICIAL_ID = 'C' + '9'.repeat(32);

const OFFICIAL_CK210_OPTION = {
  id: OFFICIAL_CK210_ID,
  name: 'CK210',
  source: 'official',
  officialId: OFFICIAL_CK210_ID,
};

describe('normalizeGroupName', () => {
  it('trims surrounding whitespace and lowercases the name', () => {
    assert.equal(normalizeGroupName('  CK210  '), 'ck210');
    assert.equal(normalizeGroupName('Ck210\t'), 'ck210');
    assert.equal(normalizeGroupName(' 新群組 '), '新群組');
  });

  it('returns an empty string for blank, null, and undefined input', () => {
    assert.equal(normalizeGroupName(''), '');
    assert.equal(normalizeGroupName('   \t '), '');
    assert.equal(normalizeGroupName(null), '');
    assert.equal(normalizeGroupName(undefined), '');
  });
});

describe('buildAdminGroupOptions', () => {
  it('keeps only the official option when a bridge group shares its normalized name', () => {
    const options = buildAdminGroupOptions(
      [
        {
          group_id: OFFICIAL_CK210_ID,
          group_name: 'CK210',
          picture_url: 'https://example.test/picture.png',
        },
        { group_id: OFFICIAL_OTHER_ID, group_name: 'Test1' },
      ],
      [{ id: BRIDGE_CK210_MID, name: ' ck210 ' }]
    );

    assert.deepEqual(options, [
      OFFICIAL_CK210_OPTION,
      {
        id: OFFICIAL_OTHER_ID,
        name: 'Test1',
        source: 'official',
        officialId: OFFICIAL_OTHER_ID,
      },
    ]);
  });

  it('appends bridge-only groups after the official groups', () => {
    const options = buildAdminGroupOptions(
      [{ group_id: OFFICIAL_CK210_ID, group_name: 'CK210' }],
      [
        { id: BRIDGE_CK210_MID, name: 'CK210' },
        { id: `  ${BRIDGE_ONLY_MID}  `, name: ' 新群組 ' },
      ]
    );

    assert.deepEqual(options, [
      OFFICIAL_CK210_OPTION,
      { id: BRIDGE_ONLY_MID, name: '新群組', source: 'bridge', officialId: null },
    ]);
  });

  it('falls back to the group id when the official group name is missing', () => {
    const options = buildAdminGroupOptions(
      [
        { group_id: OFFICIAL_CK210_ID, group_name: null },
        { group_id: OFFICIAL_OTHER_ID, group_name: '   ' },
      ],
      []
    );

    assert.deepEqual(options, [
      {
        id: OFFICIAL_CK210_ID,
        name: OFFICIAL_CK210_ID,
        source: 'official',
        officialId: OFFICIAL_CK210_ID,
      },
      {
        id: OFFICIAL_OTHER_ID,
        name: OFFICIAL_OTHER_ID,
        source: 'official',
        officialId: OFFICIAL_OTHER_ID,
      },
    ]);
  });

  it('skips blank and duplicate ids while preserving input order', () => {
    const options = buildAdminGroupOptions(
      [
        { group_id: '   ', group_name: '空白' },
        { group_id: ` ${OFFICIAL_OTHER_ID} `, group_name: '第二位' },
        { group_id: OFFICIAL_CK210_ID, group_name: 'CK210' },
        { group_id: OFFICIAL_OTHER_ID, group_name: '重複官方' },
        { group_id: '', group_name: null },
      ],
      [
        { id: '   ', name: '空白 bridge' },
        { id: OFFICIAL_CK210_ID, name: '與官方同 id' },
        { id: BRIDGE_ONLY_MID, name: '新群組' },
        { id: ` ${BRIDGE_ONLY_MID} `, name: '重複 bridge' },
      ]
    );

    assert.deepEqual(options, [
      {
        id: OFFICIAL_OTHER_ID,
        name: '第二位',
        source: 'official',
        officialId: OFFICIAL_OTHER_ID,
      },
      OFFICIAL_CK210_OPTION,
      { id: BRIDGE_ONLY_MID, name: '新群組', source: 'bridge', officialId: null },
    ]);
  });

  it('skips bridge groups whose name is blank after trimming', () => {
    const options = buildAdminGroupOptions(
      [{ group_id: OFFICIAL_CK210_ID, group_name: 'CK210' }],
      [
        { id: BRIDGE_ONLY_MID, name: '   ' },
        { id: BRIDGE_UNLISTED_MID, name: '\t\n' },
        { id: BRIDGE_CK210_MID, name: '' },
      ]
    );

    assert.deepEqual(options, [OFFICIAL_CK210_OPTION]);
  });

  it('dedupes a bridge group when trimmed names match despite opposite padding', () => {
    const options = buildAdminGroupOptions(
      [{ group_id: OFFICIAL_CK210_ID, group_name: 'CK210 ' }],
      [{ id: BRIDGE_CK210_MID, name: '  CK210' }]
    );

    assert.deepEqual(options, [OFFICIAL_CK210_OPTION]);
  });
});

describe('resolveAdminGroupTarget', () => {
  it('treats blank and missing targets as empty', () => {
    const options = [OFFICIAL_CK210_OPTION];
    assert.deepEqual(resolveAdminGroupTarget(options, [], ''), {
      value: '',
      kind: 'empty',
      option: null,
    });
    assert.deepEqual(resolveAdminGroupTarget(options, [], '   '), {
      value: '',
      kind: 'empty',
      option: null,
    });
    assert.deepEqual(resolveAdminGroupTarget(options, [], null), {
      value: '',
      kind: 'empty',
      option: null,
    });
    assert.deepEqual(resolveAdminGroupTarget(options, [], undefined), {
      value: '',
      kind: 'empty',
      option: null,
    });
  });

  it('resolves an exact official option id to that option', () => {
    const options = [
      OFFICIAL_CK210_OPTION,
      {
        id: OFFICIAL_OTHER_ID,
        name: 'Test1',
        source: 'official',
        officialId: OFFICIAL_OTHER_ID,
      },
    ];
    assert.deepEqual(
      resolveAdminGroupTarget(options, [], ` ${OFFICIAL_CK210_ID} `),
      { value: OFFICIAL_CK210_ID, kind: 'official', option: OFFICIAL_CK210_OPTION }
    );
  });

  it('resolves a bridge-only option id to the bridge option', () => {
    const bridgeOption = {
      id: BRIDGE_ONLY_MID,
      name: '新群組',
      source: 'bridge',
      officialId: null,
    };
    assert.deepEqual(
      resolveAdminGroupTarget([OFFICIAL_CK210_OPTION, bridgeOption], [], BRIDGE_ONLY_MID),
      { value: BRIDGE_ONLY_MID, kind: 'bridge', option: bridgeOption }
    );
  });

  it('maps a bridge mid to the official group when the bridge name matches an official group name', () => {
    const bridge = [{ id: BRIDGE_CK210_MID, name: 'CK210' }];
    const options = buildAdminGroupOptions(
      [{ group_id: OFFICIAL_CK210_ID, group_name: 'CK210' }],
      bridge
    );

    assert.deepEqual(resolveAdminGroupTarget(options, bridge, BRIDGE_CK210_MID), {
      value: OFFICIAL_CK210_ID,
      kind: 'official',
      option: OFFICIAL_CK210_OPTION,
    });
    // Bridge mids are matched case-insensitively, before the official `C…` pattern check.
    assert.deepEqual(
      resolveAdminGroupTarget(options, bridge, `  ${BRIDGE_CK210_MID.toUpperCase()}  `),
      { value: OFFICIAL_CK210_ID, kind: 'official', option: OFFICIAL_CK210_OPTION }
    );
  });

  it('keeps a bridge-only mid as the target and returns its bridge option', () => {
    const bridge = [{ id: BRIDGE_ONLY_MID, name: '新群組' }];
    const options = buildAdminGroupOptions(
      [{ group_id: OFFICIAL_CK210_ID, group_name: 'CK210' }],
      bridge
    );
    const bridgeOption = options.find((option) => option.id === BRIDGE_ONLY_MID);
    assert.ok(bridgeOption);

    assert.deepEqual(resolveAdminGroupTarget(options, bridge, BRIDGE_ONLY_MID), {
      value: BRIDGE_ONLY_MID,
      kind: 'bridge',
      option: bridgeOption,
    });
  });

  it('returns a bridge target without an option when no option exists for that bridge mid', () => {
    const bridge = [{ id: BRIDGE_UNLISTED_MID, name: '未列出群組' }];
    const options = buildAdminGroupOptions(
      [{ group_id: OFFICIAL_CK210_ID, group_name: 'CK210' }],
      []
    );

    assert.deepEqual(resolveAdminGroupTarget(options, bridge, BRIDGE_UNLISTED_MID), {
      value: BRIDGE_UNLISTED_MID,
      kind: 'bridge',
      option: null,
    });
  });

  it('accepts an unlisted official group id as an official target without an option', () => {
    assert.deepEqual(
      resolveAdminGroupTarget([OFFICIAL_CK210_OPTION], [], UNLISTED_OFFICIAL_ID),
      { value: UNLISTED_OFFICIAL_ID, kind: 'official', option: null }
    );
  });

  it('matches a group name against the option list', () => {
    const bridgeOption = {
      id: BRIDGE_ONLY_MID,
      name: '新群組',
      source: 'bridge',
      officialId: null,
    };
    const options = [OFFICIAL_CK210_OPTION, bridgeOption];

    assert.deepEqual(resolveAdminGroupTarget(options, [], '  ck210 '), {
      value: OFFICIAL_CK210_ID,
      kind: 'official',
      option: OFFICIAL_CK210_OPTION,
    });
    assert.deepEqual(resolveAdminGroupTarget(options, [], ' 新群組 '), {
      value: BRIDGE_ONLY_MID,
      kind: 'bridge',
      option: bridgeOption,
    });
  });

  it('returns unknown for values that match neither ids nor names', () => {
    const options = [OFFICIAL_CK210_OPTION];

    assert.deepEqual(
      resolveAdminGroupTarget(options, [{ id: BRIDGE_CK210_MID, name: 'CK210' }], '  不存在的群組  '),
      { value: '不存在的群組', kind: 'unknown', option: null }
    );
    // Lowercase bridge mids only match when the bridge group list contains them.
    assert.deepEqual(resolveAdminGroupTarget(options, [], BRIDGE_CK210_MID), {
      value: BRIDGE_CK210_MID,
      kind: 'unknown',
      option: null,
    });
  });

  it('normalizes a padded uppercase bridge mid to its canonical target id', () => {
    const officialBridge = [{ id: BRIDGE_CK210_MID, name: 'CK210' }];
    const officialOptions = buildAdminGroupOptions(
      [{ group_id: OFFICIAL_CK210_ID, group_name: 'CK210' }],
      officialBridge
    );
    assert.deepEqual(
      resolveAdminGroupTarget(
        officialOptions,
        officialBridge,
        '  C0123456789ABCDEF0123456789ABCDEF  '
      ),
      { value: OFFICIAL_CK210_ID, kind: 'official', option: OFFICIAL_CK210_OPTION }
    );

    const bridgeOnly = [{ id: BRIDGE_ONLY_MID, name: '新群組' }];
    const bridgeOnlyOptions = buildAdminGroupOptions(
      [{ group_id: OFFICIAL_CK210_ID, group_name: 'CK210' }],
      bridgeOnly
    );
    const bridgeOnlyOption = bridgeOnlyOptions.find(
      (option) => option.id === BRIDGE_ONLY_MID
    );
    assert.ok(bridgeOnlyOption);
    assert.deepEqual(
      resolveAdminGroupTarget(
        bridgeOnlyOptions,
        bridgeOnly,
        `\t${BRIDGE_ONLY_MID.toUpperCase()} `
      ),
      { value: BRIDGE_ONLY_MID, kind: 'bridge', option: bridgeOnlyOption }
    );
  });

  it('returns the first matching official option by name when official names collide', () => {
    const first = {
      id: OFFICIAL_CK210_ID,
      name: 'CK210',
      source: 'official',
      officialId: OFFICIAL_CK210_ID,
    };
    const second = {
      id: OFFICIAL_OTHER_ID,
      name: 'ck210',
      source: 'official',
      officialId: OFFICIAL_OTHER_ID,
    };
    const options = buildAdminGroupOptions(
      [
        { group_id: OFFICIAL_CK210_ID, group_name: 'CK210' },
        { group_id: OFFICIAL_OTHER_ID, group_name: ' ck210 ' },
      ],
      []
    );

    assert.deepEqual(options, [first, second]);
    assert.deepEqual(resolveAdminGroupTarget(options, [], 'CK210'), {
      value: OFFICIAL_CK210_ID,
      kind: 'official',
      option: first,
    });
    assert.deepEqual(resolveAdminGroupTarget(options, [], OFFICIAL_OTHER_ID), {
      value: OFFICIAL_OTHER_ID,
      kind: 'official',
      option: second,
    });
  });
});

describe('applyAdminGroupTargetChoice', () => {
  const RESOLVED_EMPTY = { value: '', kind: 'empty', option: null };
  const RESOLVED_OFFICIAL = {
    value: OFFICIAL_OTHER_ID,
    kind: 'official',
    option: null,
  };
  const RESOLVED_BRIDGE = {
    value: BRIDGE_ONLY_MID,
    kind: 'bridge',
    option: null,
  };
  const RESOLVED_UNKNOWN = {
    value: '不存在的群組',
    kind: 'unknown',
    option: null,
  };

  it('returns current unchanged when the target was not touched', () => {
    const current = {
      lineGroupId: OFFICIAL_CK210_ID,
      secondaryTarget: BRIDGE_ONLY_MID,
    };

    const result = applyAdminGroupTargetChoice(current, RESOLVED_EMPTY, false);

    assert.equal(result, current);
    assert.deepEqual(result, current);
  });

  it('clears only the secondary override on empty when both fields are set', () => {
    assert.deepEqual(
      applyAdminGroupTargetChoice(
        { lineGroupId: OFFICIAL_CK210_ID, secondaryTarget: BRIDGE_ONLY_MID },
        RESOLVED_EMPTY,
        true
      ),
      { lineGroupId: OFFICIAL_CK210_ID, secondaryTarget: '' }
    );
  });

  it('clears both fields on empty when no secondary override is set', () => {
    const current = { lineGroupId: OFFICIAL_CK210_ID, secondaryTarget: '' };
    assert.deepEqual(applyAdminGroupTargetChoice(current, RESOLVED_EMPTY, true), {
      lineGroupId: '',
      secondaryTarget: '',
    });
    assert.deepEqual(
      applyAdminGroupTargetChoice(
        { lineGroupId: OFFICIAL_CK210_ID, secondaryTarget: '   ' },
        RESOLVED_EMPTY,
        true
      ),
      { lineGroupId: '', secondaryTarget: '' }
    );
  });

  it('clears both fields on empty when the login gate is blank', () => {
    assert.deepEqual(
      applyAdminGroupTargetChoice(
        { lineGroupId: '   ', secondaryTarget: BRIDGE_ONLY_MID },
        RESOLVED_EMPTY,
        true
      ),
      { lineGroupId: '', secondaryTarget: '' }
    );
  });

  it('writes an official choice to the login gate and clears the secondary override', () => {
    assert.deepEqual(
      applyAdminGroupTargetChoice(
        { lineGroupId: OFFICIAL_CK210_ID, secondaryTarget: BRIDGE_ONLY_MID },
        RESOLVED_OFFICIAL,
        true
      ),
      { lineGroupId: OFFICIAL_OTHER_ID, secondaryTarget: '' }
    );
  });

  it('writes a bridge choice only to the secondary target and keeps the login gate', () => {
    assert.deepEqual(
      applyAdminGroupTargetChoice(
        { lineGroupId: OFFICIAL_CK210_ID, secondaryTarget: '' },
        RESOLVED_BRIDGE,
        true
      ),
      { lineGroupId: OFFICIAL_CK210_ID, secondaryTarget: BRIDGE_ONLY_MID }
    );
  });

  it('writes an unknown choice only to the secondary target and keeps the login gate', () => {
    assert.deepEqual(
      applyAdminGroupTargetChoice(
        { lineGroupId: OFFICIAL_CK210_ID, secondaryTarget: BRIDGE_ONLY_MID },
        RESOLVED_UNKNOWN,
        true
      ),
      { lineGroupId: OFFICIAL_CK210_ID, secondaryTarget: '不存在的群組' }
    );
  });

  it('never writes a bridge mid into lineGroupId even when the login gate is blank', () => {
    assert.deepEqual(
      applyAdminGroupTargetChoice(
        { lineGroupId: '', secondaryTarget: '' },
        RESOLVED_BRIDGE,
        true
      ),
      { lineGroupId: '', secondaryTarget: BRIDGE_ONLY_MID }
    );
  });
});
