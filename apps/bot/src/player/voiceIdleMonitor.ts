import type { Logger } from "../logger";

/** How long the bot stays in a voice channel with nobody listening before it leaves. */
export const VOICE_IDLE_LEAVE_MS = 10 * 60 * 1000;

type VoiceIdleMonitorOptions = {
  guildId: string;
  idleMs?: number;
  /**
   * People (not bots) in the bot's voice channel, or null when the bot is not
   * connected or the count is unknown. Null never starts the countdown: the
   * bot must not leave on missing information.
   */
  countListeners: () => number | null;
  /** Leaves the channel. Re-checks the count itself, under the player's lock. */
  onIdle: () => Promise<void>;
  log: Logger;
};

/**
 * Starts a countdown when the bot's voice channel empties and cancels it when
 * someone comes back. It owns only the timer; the player decides what leaving
 * means. Call `evaluate` after anything that can change who is in the channel
 * (voice state updates, connect, restore) and `dispose` when the player goes.
 *
 * Runs on the Node event loop only. The timer callback re-reads the count, so
 * a listener who rejoined in the same tick as the deadline still keeps the bot.
 */
export class VoiceIdleMonitor {
  private timer: NodeJS.Timeout | null = null;
  private readonly idleMs: number;

  constructor(private readonly options: VoiceIdleMonitorOptions) {
    this.idleMs = options.idleMs ?? VOICE_IDLE_LEAVE_MS;
  }

  get counting(): boolean {
    return this.timer !== null;
  }

  evaluate(): void {
    const listeners = this.options.countListeners();
    if (listeners === null || listeners > 0) {
      this.cancel();
      return;
    }

    if (this.timer) {
      return;
    }

    this.options.log.info("Voice channel is empty; leaving if nobody returns.", {
      guildId: this.options.guildId,
      idleMs: this.idleMs,
    });
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.options.countListeners() !== 0) {
        return;
      }

      void this.options.onIdle().catch((error) => {
        this.options.log.error("Failed to leave an idle voice channel.", {
          guildId: this.options.guildId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }, this.idleMs);
    // A pending idle check must not keep the process alive during shutdown.
    this.timer.unref?.();
  }

  cancel(): void {
    if (!this.timer) {
      return;
    }

    clearTimeout(this.timer);
    this.timer = null;
  }

  dispose(): void {
    this.cancel();
  }
}
