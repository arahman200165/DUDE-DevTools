// A stand-in for dude-recognizer.exe for windows-ink-engine.spec.ts: the same protocol (one JSON request on stdin, one JSON answer on stdout), with a failure mode chosen by the first argument.
// Never shipped: it exists only so the engine's spawn, limits and error mapping can be tested on any machine without the real executable.
const mode = process.argv[2] ?? 'ok';
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  const request = JSON.parse(input);
  const write = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
  if (mode === 'exit1') process.exit(1);
  if (mode === 'access-violation') process.exit(0xc0000005);
  if (mode === 'crash-on-recognize' && request.command === 'recognize') process.exit(0xc0000005);
  if (mode === 'hang') { setInterval(() => undefined, 1000); return; }
  if (mode === 'flood') { process.stdout.write('x'.repeat(5 * 1024 * 1024)); return; }
  if (mode === 'malformed') { process.stdout.write('{"ok":true,'); return; }
  if (mode === 'wrong-shape') { write({ ok: true, command: request.command, available: true, recognizer: 7, lines: 'no' }); return; }
  if (mode === 'wrong-command') { write({ ok: true, command: 'check', available: true, recognizer: 'r', lines: [] }); return; }
  if (mode === 'feature-missing') { write({ ok: true, command: request.command, available: false, reason: 'handwriting-language-feature-missing', registered: 0, lines: [] }); return; }
  if (mode === 'env') {
    const keys = Object.keys(process.env).map((k) => k.toLowerCase()).sort();
    write({ ok: true, command: request.command, available: true, recognizer: 'fake', lines: request.command === 'check' ? [] : [{ text: JSON.stringify({ keys, cwd: process.cwd(), temp: process.env.TEMP, tmp: process.env.TMP }), strokeIndexes: [0] }] });
    return;
  }
  if (request.command === 'check') { write({ ok: true, command: 'check', available: true, recognizer: 'Fake English Recognizer', lines: [] }); return; }
  // recognize: one line per stroke, "stroke <n>" with the stroke's own point count, plus an out-of-range index the engine must drop.
  const lines = request.strokes.map((stroke, index) => ({ text: `stroke ${index} has ${stroke.x.length} points`, strokeIndexes: index === 0 ? [0, 999] : [index] }));
  write({ ok: true, command: 'recognize', available: true, recognizer: 'Fake English Recognizer', lines });
});
