const {
  COMMANDS, MAX_MESSAGE_CHARS, commandAge, isCode, newCode, parseCommand, parseState, readSubprotocols, subprotocols,
} = await import('../src/remote/protocol');
const { check, report, suite } = await import('./harness');

const state = { at: 5, state: 'running', control: { kind: 'gear', number: 12, count: 24 }, target: { grade: 4.1 }, elapsed: 61, mode: 'erg', blockEnd: 300 };

suite('the room code', () => {
  const codes = new Set(Array.from({ length: 200 }, () => newCode()));
  check('128 random bits, url-safe', codes.size === 200 && [...codes].every(isCode));
  const code = [...codes][0];
  const read = readSubprotocols(subprotocols('phone', code).join(', '));
  check('role and code survive the header', read?.role === 'phone' && read.code === code);
  for (const bad of [null, '', `phone.${code}`, `x, phone.${code}`, `${subprotocols('phone', 'short').join()}`, subprotocols('admin' as 'host', code).join()]) {
    check(`refuses ${String(bad).slice(0, 30)}`, readSubprotocols(bad) === undefined);
  }
});

suite('messages', () => {
  check('every command reads back', COMMANDS.every((cmd) => parseCommand(JSON.stringify({ cmd, at: 1, waited: 2 }))?.cmd === cmd));
  const extra = parseCommand(JSON.stringify({ cmd: 'lap', at: 1, waited: 2, note: 'hi' }));
  check('unknown fields are left behind', JSON.stringify(extra) === '{"cmd":"lap","at":1,"waited":2}');
  for (const bad of ['', 'x', '[]', 'null', '{"cmd":"toggle","at":1,"waited":2}', '{"cmd":"lap"}', '{"cmd":"lap","at":1,"waited":-9}', new ArrayBuffer(4)]) {
    check(`not a command: ${String(bad)}`, parseCommand(bad) === undefined);
  }
  check('oversized', parseCommand(JSON.stringify({ cmd: 'lap', at: 1, waited: 2, pad: 'x'.repeat(MAX_MESSAGE_CHARS) })) === undefined);
  check('a state reads back whole', JSON.stringify(parseState(JSON.stringify(state))) === JSON.stringify(state));
  check('a state with heart rate loses it', !JSON.stringify(parseState(JSON.stringify({ ...state, heartRate: 150 }))).includes('150'));
  const { mode: _mode, blockEnd: _blockEnd, ...older } = state;
  const fromOlder = parseState(JSON.stringify(older));
  check('an older page\'s state has no mode or block', fromOlder?.elapsed === 61 && fromOlder.mode === null && fromOlder.blockEnd === null);
  check('a bad mode or block end is refused', [{ mode: 'auto' }, { blockEnd: '300' }]
    .every((bad) => parseState(JSON.stringify({ ...state, ...bad })) === undefined));
  check('a state with a bad control is refused', parseState(JSON.stringify({ ...state, control: { kind: 'none', why: 'x' } })) === undefined);
});

suite('a command\'s age ignores the phone\'s clock', () => {
  // the laptop sent its state at 1,000,000; the phone, whose clock is an hour
  // off, got it and tapped 5 s later by its own count
  const sent = 1_000_000;
  const phoneReceived = sent + 3_600_000 + 40;
  const phoneTapped = phoneReceived + 5000;
  const command = { cmd: 'lap' as const, at: sent, waited: phoneTapped - phoneReceived };
  check('80 ms round trip', commandAge(sent + 5080, command) === 80);
  check('stuck for 3 s', commandAge(sent + 8080, command) === 3080);
});
report();
