// The graph layout worker (32-SS5, Milestone 1020, PD-251 as amended by spike 1005), built by Angular as its own worker chunk requested only when a graph opens, so the force layout is neither in the initial
// bundle nor on the main thread (5,000 nodes and 20,000 edges block the page for 2.3 to 2.6 s in one task). It owns no logic: `LayoutRunner` is the protocol, this file is the Worker host (a MessageChannel
// yield between slices lets a `pin` or `reheat` in between).
import { LayoutRunner, type LayoutEvent, type LayoutRequest } from './graph-layout-protocol';

const runner = new LayoutRunner({
  sliceMs: 12,
  postEveryMs: 16,
  maxIterations: 100_000,
  now: () => performance.now(),
  emit: (event: LayoutEvent) => (event.type === 'error' ? postMessage(event) : postMessage(event, [event.positions.buffer])),
});

const channel = new MessageChannel();
let scheduled = false;
const schedule = (): void => {
  if (scheduled) return;
  scheduled = true;
  channel.port2.postMessage(0);
};
channel.port1.onmessage = () => {
  scheduled = false;
  try {
    if (runner.slice()) schedule();
  } catch (error) {
    postMessage({ type: 'error', message: error instanceof Error ? error.message : 'layout failed' } satisfies LayoutEvent);
  }
};

self.onmessage = (message: MessageEvent<LayoutRequest>) => {
  try {
    runner.handle(message.data);
    if (runner.working) schedule();
  } catch (error) {
    postMessage({ type: 'error', message: error instanceof Error ? error.message : 'layout failed' } satisfies LayoutEvent);
  }
};
