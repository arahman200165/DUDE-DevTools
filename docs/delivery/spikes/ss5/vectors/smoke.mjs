import { createEmbedder, cosine } from './lib-embed.mjs';
for (const [model, variant] of [['bge-small', 'fp32'], ['bge-small', 'int8'], ['minilm', 'fp32'], ['minilm', 'int8']]) {
  const t0 = performance.now();
  const e = await createEmbedder({ model, variant });
  const t1 = performance.now();
  const docs = ['The cat sits on the mat.', 'A feline rests on a rug.', 'Quarterly revenue grew by twelve percent.', 'SQLite virtual tables store vectors.'];
  const v = await e.embedBatch(docs);
  const t2 = performance.now();
  console.log(model, variant, 'inputs', e.inputNames.join(','), 'outputs', e.outputNames.join(','), 'dim', v[0].length, 'load', Math.round(t1 - t0), 'first', Math.round(t2 - t1), 'cos(cat,feline)', cosine(v[0], v[1]).toFixed(3), 'cos(cat,revenue)', cosine(v[0], v[2]).toFixed(3), 'cos(cat,sqlite)', cosine(v[0], v[3]).toFixed(3));
}
