/** The few Redis commands the alerts use, in memory. `down` makes every one fail, like an outage. */
export class FakeRedis {
  down = false;
  private readonly hashes = new Map<string, Map<string, string>>();
  private readonly sets = new Map<string, Map<string, number>>();
  private readonly values = new Map<string, string>();

  private run<T>(fn: () => T): Promise<T> {
    return this.down ? Promise.reject(new Error('connect ECONNREFUSED')) : Promise.resolve(fn());
  }
  private hash(key: string) {
    if (!this.hashes.has(key)) this.hashes.set(key, new Map());
    return this.hashes.get(key)!;
  }

  ping = () => this.run(() => 'PONG');
  get = (key: string) => this.run(() => this.values.get(key) ?? null);
  set = (key: string, value: string | number) => this.run(() => (this.values.set(key, String(value)), 'OK'));
  hget = (key: string, field: string) => this.run(() => this.hash(key).get(field) ?? null);
  hgetall = (key: string) => this.run(() => Object.fromEntries(this.hash(key)));
  hset = (key: string, field: string, value: string | number) => this.run(() => (this.hash(key).set(field, String(value)), 1));
  hsetnx = (key: string, field: string, value: string | number) =>
    this.run(() => (this.hash(key).has(field) ? 0 : (this.hash(key).set(field, String(value)), 1)));
  hdel = (key: string, field: string) => this.run(() => (this.hash(key).delete(field) ? 1 : 0));
  del = (key: string) => this.run(() => (this.sets.delete(key) || this.values.delete(key) ? 1 : 0));

  /** Counts one more in a sliding window: zadd, zremrangebyscore, zcard, pexpire. */
  multi() {
    const steps: (() => unknown)[] = [];
    const set = (key: string) => {
      if (!this.sets.has(key)) this.sets.set(key, new Map());
      return this.sets.get(key)!;
    };
    const chain = {
      zadd: (key: string, score: number, member: string) => (steps.push(() => set(key).set(member, score).size), chain),
      zremrangebyscore: (key: string, _min: string, max: number) => (
        steps.push(() => [...set(key)].filter(([, s]) => s <= max).forEach(([m]) => set(key).delete(m))), chain
      ),
      zcard: (key: string) => (steps.push(() => set(key).size), chain),
      pexpire: () => (steps.push(() => 1), chain),
      exec: () => this.run(() => steps.map((s) => [null, s()])),
    };
    return chain;
  }
}
