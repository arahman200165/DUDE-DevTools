import { HashLocationStrategy } from '@angular/common';
import { Injectable } from '@angular/core';

/** Preserve the bootstrap marker while Angular changes the hash route. */
@Injectable()
export class SampleLocationStrategy extends HashLocationStrategy {
  override prepareExternalUrl(path: string): string {
    return `${location.pathname}${location.search}${super.prepareExternalUrl(path)}`;
  }
}
