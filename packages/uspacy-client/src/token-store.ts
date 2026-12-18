export interface StoredToken {
  /** The `jwt`: goes into ordinary requests. */
  token: string;
  /** Goes only into the refresh call. */
  refreshToken: string;
  /** When `token` ends, epoch milliseconds. */
  expiresAt: number;
}

/** Where the current token lives; replace it to share a token between processes. */
export interface TokenStore {
  get(): Promise<StoredToken | undefined>;
  set(token: StoredToken): Promise<void>;
}

export class MemoryTokenStore implements TokenStore {
  private stored: StoredToken | undefined;

  get(): Promise<StoredToken | undefined> {
    return Promise.resolve(this.stored);
  }

  set(token: StoredToken): Promise<void> {
    this.stored = token;
    return Promise.resolve();
  }
}
