import { requireOptionalNativeModule } from 'expo-modules-core';
import type { SecureScreenPort } from './secure-screen';

interface NativeSecureScreenModule {
  acquire(owner: string): Promise<boolean>;
  release(owner: string): Promise<boolean>;
  reapply(): Promise<boolean>;
}

/** The `dude-devtools-secure-screen` module (Android), or null where it is absent. Null makes every secure screen `failed`: nothing is shown (see `secure-screen.ts`). */
export function nativeSecureScreen(): SecureScreenPort | null {
  const native = requireOptionalNativeModule<NativeSecureScreenModule>('DudeDevToolsSecureScreen');
  if (native === null) return null;
  return { acquire: (owner) => native.acquire(owner), release: (owner) => native.release(owner), reapply: () => native.reapply() };
}
