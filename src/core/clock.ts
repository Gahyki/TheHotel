/** The only source of "now" in the library. Inject a fixed clock in tests. */
export interface Clock {
  now(): Date;
}

export const systemClock: Clock = {
  now: () => new Date(),
};
