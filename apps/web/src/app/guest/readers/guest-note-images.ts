/** A note's images as `blob:` URLs, read from the item's attachments route and revoked with the editor that shows them. */
export class GuestNoteImages {
  private urls: string[] = [];
  private closed = false;

  constructor(
    private readonly bytes: (url: string) => Promise<Blob>,
    private readonly urlOf: (sha256: string) => string | undefined,
  ) {}

  readonly resolve = (sha256: string): Promise<string> | undefined => {
    const address = this.urlOf(sha256);
    if (address === undefined) return undefined;
    return this.bytes(address).then((blob) => {
      const url = URL.createObjectURL(blob);
      // A late image of a closed note is revoked at once.
      if (this.closed) URL.revokeObjectURL(url);
      else this.urls.push(url);
      return url;
    });
  };

  close(): void {
    this.closed = true;
    for (const url of this.urls) URL.revokeObjectURL(url);
    this.urls = [];
  }
}
