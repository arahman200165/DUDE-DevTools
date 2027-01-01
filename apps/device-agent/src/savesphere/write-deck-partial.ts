import { writeFile } from 'node:fs/promises';
import { basename, isAbsolute } from 'node:path';
import { OWNER_DECK_PARTIAL } from '@dude-devtools/contracts';

/** The one file a deck export writes on the Agent (32-SS6, Milestone 1102): the partial main named beside the file the owner picked. */
export const isDeckPartialPath = (path: unknown): path is string => typeof path === 'string' && isAbsolute(path) && OWNER_DECK_PARTIAL.test(basename(path));

/** 'wx': never onto a file that is already there; main renames it over the owner's choice, or removes it. */
export const writeDeckPartial = (path: string, bytes: Uint8Array): Promise<void> => writeFile(path, bytes, { flag: 'wx' });
