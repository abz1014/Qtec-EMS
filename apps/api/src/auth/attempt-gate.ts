/**
 * Lets no more password checks of one account run at a time than it has tries left before the lock, so guesses sent
 * together get no further than guesses sent one by one. The others wait and then read the account again: a right
 * sign-in is only ever delayed, never counted or refused for being one of several. One API process holds the state.
 */
export class AttemptGate {
  private readonly accounts = new Map<
    string,
    { running: number; ended: number; waiting: (() => void)[] }
  >();

  /**
   * `read` gives the account as it is now and how many tries it has left, or null to go no further.
   * `meanwhile` stands in for the check a refused request does not get: it starts as soon as the request has to wait
   * (or is refused at once), so that a refused one is not answered later than a name with no account.
   */
  async enter<T>(
    id: string,
    read: () => Promise<{ value: T; left: number } | { value: T; refused: true } | null>,
    meanwhile?: () => Promise<unknown>,
  ): Promise<{ value: T; done: () => void } | { value: T; refused: true } | null> {
    let account = this.accounts.get(id);
    if (!account) {
      account = { running: 0, ended: 0, waiting: [] };
      this.accounts.set(id, account);
    }
    const a = account;
    let standIn: Promise<unknown> | undefined;
    for (;;) {
      const ended = a.ended;
      const now = await read();
      if (!now) return now;
      if ('refused' in now) {
        await (standIn ?? meanwhile?.());
        return now;
      }
      // a check ended while the account was being read: what was read may be from before it
      if (a.ended !== ended) continue;
      if (a.running < Math.max(1, now.left)) {
        a.running += 1;
        return {
          value: now.value,
          done: () => {
            a.running -= 1;
            a.ended += 1;
            for (const wake of a.waiting.splice(0)) wake();
          },
        };
      }
      if (!standIn && meanwhile) {
        standIn = meanwhile();
        void standIn.catch(() => undefined); // awaited only by a request that is refused
      }
      await new Promise<void>((wake) => a.waiting.push(wake));
    }
  }
}
