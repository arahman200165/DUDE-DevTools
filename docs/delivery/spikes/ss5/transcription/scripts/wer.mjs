// usage: node wer.mjs <script.txt> <transcript.json|txt>
import { wer, jsonSegments, segText, readFileSync } from './lib.mjs';
const [ref, hyp] = process.argv.slice(2);
const refText = readFileSync(ref, 'utf8');
const hypText = hyp.endsWith('.json') ? segText(jsonSegments(hyp)) : readFileSync(hyp, 'utf8');
console.log(JSON.stringify(wer(refText, hypText)));
