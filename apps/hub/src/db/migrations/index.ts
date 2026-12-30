import type { Migration } from '@dude-devtools/sqlite-store';
import { migration0001 } from './0001-initial.js';
import { migration0002 } from './0002-owner-reset.js';
import { migration0003 } from './0003-sync.js';
import { migration0004 } from './0004-tls-sources.js';
import { migration0005 } from './0005-web-browsers.js';
import { migration0006 } from './0006-ip-blocks.js';
import { migration0007 } from './0007-session-step-up.js';
import { migration0008 } from './0008-device-repair.js';
import { migration0009 } from './0009-notifications.js';
import { migration0010 } from './0010-collab.js';
import { migration0011 } from './0011-oidc.js';
import { migration0012 } from './0012-oidc-link.js';
import { migration0013 } from './0013-standby-grants.js';
import { migration0014 } from './0014-vault-tokens.js';
import { migration0015 } from './0015-guests.js';
import { migration0016 } from './0016-guest-flows.js';
import { migration0017 } from './0017-phone-owner.js';

export type { Migration };

/** Append only; never edit a shipped migration. */
export const HUB_MIGRATIONS: readonly Migration[] = [migration0001, migration0002, migration0003, migration0004, migration0005, migration0006, migration0007, migration0008, migration0009, migration0010, migration0011, migration0012, migration0013, migration0014, migration0015, migration0016, migration0017];
